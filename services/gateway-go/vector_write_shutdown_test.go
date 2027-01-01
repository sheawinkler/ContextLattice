package main

import (
	"context"
	"errors"
	"net"
	"net/http"
	"testing"
	"time"
)

func drainTestVectorWrites(t *testing.T, s *server) {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	if err := s.drainVectorWrites(ctx); err != nil {
		t.Errorf("vector writes did not finish before fixture teardown: %v", err)
	}
}

func testVectorSlot(t *testing.T, s *server, slots *chan struct{}) context.Context {
	t.Helper()
	work, skip := s.reserveVectorWrite(slots, func() int { return 1 })
	if skip != "" || work == nil {
		t.Fatalf("cannot admit vector write: %s", skip)
	}
	return work
}

func TestGatewayVectorWriteShutdownWaitsForBothProviders(t *testing.T) {
	s := &server{}
	q := testVectorSlot(t, s, &s.qdrantWriteFanoutSem)
	p := testVectorSlot(t, s, &s.pgvectorWriteFanoutSem)
	if _, skip := s.reserveVectorWrite(&s.pgvectorWriteFanoutSem, func() int { return 1 }); skip != "skipped_async_backpressure" {
		t.Fatalf("busy status %q", skip)
	}
	listener, err := net.Listen("tcp4", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer listener.Close()
	shutdown, stop := context.WithCancel(context.Background())
	defer stop()
	draining := make(chan struct{})
	h := newGatewayStartupHandler()
	h.activate(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusNoContent)
	}), func(ctx context.Context) error {
		close(draining)
		return s.drainVectorWrites(ctx)
	})
	httpServer := newGatewayHTTPServer(h)
	defer httpServer.Close()
	completed := make(chan error, 1)
	go func() { completed <- serveGatewayUntilShutdown(shutdown, httpServer, listener, 2*time.Second) }()
	client := &http.Client{Timeout: time.Second}
	resp, err := client.Get("http://" + listener.Addr().String() + "/")
	if err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()
	stop()
	select {
	case <-draining:
	case <-time.After(time.Second):
		t.Fatal("no vector drain after HTTP shutdown")
	}
	s.releaseVectorWrite(s.qdrantWriteFanoutSem)
	select {
	case err := <-completed:
		t.Fatalf("shutdown finished with pgvector pending: %v", err)
	default:
	}
	if q.Err() != nil || p.Err() != nil {
		t.Fatal("accepted work was canceled before release")
	}
	s.releaseVectorWrite(s.pgvectorWriteFanoutSem)
	select {
	case err := <-completed:
		if err != nil {
			t.Fatal(err)
		}
	case <-time.After(time.Second):
		t.Fatal("did not finish after both providers released")
	}
	if _, skip := s.reserveVectorWrite(&s.qdrantWriteFanoutSem, func() int { return 1 }); skip != "skipped_async_shutdown" {
		t.Fatalf("unexpected admission after shutdown: %s", skip)
	}
	drainTestVectorWrites(t, s)
}

func TestGatewayVectorWriteShutdownCancelsAtDeadline(t *testing.T) {
	s := &server{}
	work := testVectorSlot(t, s, &s.qdrantWriteFanoutSem)
	alreadyExpired, cancel := context.WithDeadline(context.Background(), time.Now().Add(-time.Second))
	defer cancel()
	if err := s.drainVectorWrites(alreadyExpired); !errors.Is(err, context.DeadlineExceeded) {
		t.Fatalf("drain must report deadline: %v", err)
	}
	if !errors.Is(work.Err(), context.Canceled) {
		t.Fatalf("worker still live: %v", work.Err())
	}
	if len(s.qdrantWriteFanoutSem) != 1 {
		t.Fatal("drain disposed of someone else's slot")
	}
	s.releaseVectorWrite(s.qdrantWriteFanoutSem)
	drainTestVectorWrites(t, s)
}

func TestGatewayVectorWriteShutdownIdleAndRepeated(t *testing.T) {
	s := &server{}
	drainTestVectorWrites(t, s)
	drainTestVectorWrites(t, s)
	if work, skip := s.reserveVectorWrite(&s.pgvectorWriteFanoutSem, func() int { return 1 }); skip != "skipped_async_shutdown" || work != nil {
		t.Fatalf("unexpected admission after empty drain: %s", skip)
	}
}

func TestGatewayVectorWriteShutdownConcurrentAdmissionsAndDrain(t *testing.T) {
	s := &server{qdrantWriteFanoutSem: make(chan struct{}, 3), pgvectorWriteFanoutSem: make(chan struct{}, 3)}
	first := testVectorSlot(t, s, &s.qdrantWriteFanoutSem)
	const n = 32
	start := make(chan struct{})
	accepted := make(chan string, n)
	done := make(chan error, 2)
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	for i := range n {
		go func() {
			<-start
			slots := &s.qdrantWriteFanoutSem
			if i%2 == 0 {
				slots = &s.pgvectorWriteFanoutSem
			}
			_, status := s.reserveVectorWrite(slots, func() int { return 3 })
			if status == "" {
				s.releaseVectorWrite(*slots)
			}
			accepted <- status
		}()
	}
	for range 2 {
		go func() { <-start; done <- s.drainVectorWrites(ctx) }()
	}
	close(start)
	for range n {
		select {
		case status := <-accepted:
			switch status {
			case "", "skipped_async_shutdown", "skipped_async_backpressure":
			default:
				t.Fatalf("unknown queue status: %s", status)
			}
		case <-ctx.Done():
			t.Fatal("concurrent admission stalled")
		}
	}
	if first.Err() != nil {
		t.Fatal("drain discarded a pending job")
	}
	s.releaseVectorWrite(s.qdrantWriteFanoutSem)
	for range 2 {
		select {
		case err := <-done:
			if err != nil {
				t.Fatal(err)
			}
		case <-ctx.Done():
			t.Fatal("concurrent drain stalled")
		}
	}
	if len(s.pgvectorWriteFanoutSem) != 0 || len(s.qdrantWriteFanoutSem) != 0 {
		t.Fatal("unreleased queue slots")
	}
	if first.Err() == nil {
		t.Fatal("expected the worker context to end")
	}
}
