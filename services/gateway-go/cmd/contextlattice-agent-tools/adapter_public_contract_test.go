package main

import (
	"os"
	"path/filepath"
	"testing"
)

func TestAdapterContractDefinitionIsolation(t *testing.T) {
	path := filepath.Join(t.TempDir(), "registry.json")
	raw := `{"contracts":{"synthesis_pack.v2":{"contract_version":999},"extra.v1":{"contract_version":7}}}`
	if err := os.WriteFile(path, []byte(raw), 0600); err != nil {
		t.Fatal(err)
	}
	t.Setenv("CONTEXTLATTICE_AGENT_CONTRACTS_PATH", path)
	first := adapterContractDefinition(synthesisPackV2ContractID)
	fields := asMap(first["field_types"])
	if asInt(first["contract_version"]) != 2 || len(fields) == 0 {
		t.Fatal("expected built-in definition to take precedence")
	}
	first["contract_version"] = 0
	fields["changed"] = true
	second := adapterContractDefinition(synthesisPackV2ContractID)
	if asInt(second["contract_version"]) != 2 || asMap(second["field_types"])["changed"] != nil {
		t.Error("a caller changed a subsequent contract lookup")
	}
	if asInt(adapterContractDefinition("extra.v1")["contract_version"]) != 7 {
		t.Error("expected registry fallback for a definition outside the CLI set")
	}
	if len(adapterContractDefinition("absent.v1")) != 0 {
		t.Error("unregistered contract returned a definition")
	}
}
