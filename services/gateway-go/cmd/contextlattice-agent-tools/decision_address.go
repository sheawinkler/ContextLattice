package main

import (
	"errors"
	"os"
	"strings"
)

const decisionAddressUsage = `contextlattice decision-address make|check --project NAME --topic-path TOPIC --decision-id ID --agent-id ID (--scope NAME | --default-scope) [--pretty]

make   Print a JSON address for a trusted host to review.
check  Compare that address with CONTEXTLATTICE_NAMED_DECISION in this process.

Use the exact address from the trusted host, with a lowercase project and no spaces.
Supply each flag once. Use --default-scope only for the rule without a scope label in this exact topic.
The check reports match, different, invalid or not_set. Only a match succeeds.
Use identifiers only. The make command prints them. Keep decision text and credentials out of the arguments.
Neither command saves a setting, reads a decision, contacts a gateway or confirms permission.`

// Decode the same bounded, duplicate-free object for the host check and the
// actual lookup. An omitted or null scope must never select the default rule.
func parseNamedDecisionAddress(raw string) (namedDecisionPin, bool) {
	if len(raw) == 0 || len(raw) > 1024 {
		return namedDecisionPin{}, false
	}
	value, ok := mcpDecode([]byte(raw))
	row, _ := value.(map[string]any)
	if !ok || len(row) != 5 {
		return namedDecisionPin{}, false
	}
	var pin namedDecisionPin
	pin.project, _ = row["project"].(string)
	pin.topic, _ = row["topic_path"].(string)
	pin.id, _ = row["decision_id"].(string)
	pin.actor, _ = row["agent_id"].(string)
	pin.scope, ok = row["scope"].(string)
	return pin, ok && pin.validAddress()
}

func (pin namedDecisionPin) validAddress() bool {
	return mcpProject.MatchString(pin.project) && pin.project == strings.ToLower(pin.project) &&
		len(pin.topic) <= 240 && namedDecisionPath.MatchString(pin.topic) &&
		namedDecisionID.MatchString(pin.id) && namedDecisionActor.MatchString(pin.actor) &&
		len(pin.scope) <= 120 && (pin.scope == "" || namedDecisionPath.MatchString(pin.scope))
}

// Never fill an independent selection from the pointer or ambient defaults.
// Reject a repeated option even if it supplied the same value.
func addressOptions(args []string) (namedDecisionPin, bool, error) {
	var pin namedDecisionPin
	opts := map[string]*string{
		"--project": &pin.project, "--topic-path": &pin.topic, "--decision-id": &pin.id, "--agent-id": &pin.actor,
		"--scope": &pin.scope,
	}
	pretty := false
	invalid := errors.New("invalid decision address. Use each identifier once and choose --scope NAME or --default-scope. See contextlattice decision-address --help")
	for len(args) > 0 {
		name, value, inline := strings.Cut(args[0], "=")
		args = args[1:]
		if name == "--pretty" && !inline && !pretty {
			pretty = true
			continue
		}
		defaultScope := name == "--default-scope" && !inline
		if defaultScope {
			name = "--scope"
		}
		dest, ok := opts[name]
		if !ok {
			return pin, false, invalid
		}
		if !inline && !defaultScope {
			if len(args) == 0 {
				return pin, false, invalid
			}
			value, args = args[0], args[1:]
		}
		if !defaultScope && (value == "" || !inline && strings.HasPrefix(value, "--")) {
			return pin, false, invalid
		}
		*dest = value
		delete(opts, name)
	}
	if len(opts) != 0 || !pin.validAddress() {
		return pin, false, invalid
	}
	return pin, pretty, nil
}

func (c *cli) cmdDecisionAddress(args []string) error {
	if len(args) > 0 && (args[0] == "--help" || args[0] == "-h") {
		return c.emitUsage(decisionAddressUsage)
	}
	if len(args) == 0 || (args[0] != "make" && args[0] != "check") {
		return errors.New("choose make or check. See contextlattice decision-address --help")
	}
	if len(args) > 1 && (args[1] == "--help" || args[1] == "-h") {
		return c.emitUsage(decisionAddressUsage)
	}
	pin, pretty, err := addressOptions(args[1:])
	if err != nil {
		return err
	}
	if args[0] == "make" {
		return c.emit(map[string]string{
			"project": pin.project, "topic_path": pin.topic, "decision_id": pin.id, "scope": pin.scope, "agent_id": pin.actor,
		}, pretty)
	}

	// The diagnostic must not print either address, even on malformed input.
	raw := os.Getenv(namedDecisionEnv)
	current, ok := parseNamedDecisionAddress(raw)
	state := "match"
	switch {
	case raw == "":
		state = "not_set"
	case !ok:
		state = "invalid"
	case current != pin:
		state = "different"
	}
	if err := c.emit(map[string]any{
		"schema_id": "decision_address_check.v1", "ok": state == "match", "status": state,
		"decision_read": false, "authority_checked": false,
	}, pretty); err != nil {
		return err
	}
	if state != "match" {
		return errCLIReportedFailure
	}
	return nil
}
