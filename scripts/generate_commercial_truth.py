#!/usr/bin/env python3
"""Generate commercial plan and release projections from one canonical contract."""

from __future__ import annotations

import argparse
import copy
import hashlib
import html
import json
import re
import sys
from pathlib import Path
from typing import Any, Callable
from urllib.parse import quote, urlencode


CONTRACT_PATH = Path("config/commercial_truth.v1.json")
PUBLIC_JSON_PATH = Path("docs/public_overview/commercial-truth.json")
TYPESCRIPT_PATH = Path("contextlattice-dashboard/lib/billing/commercial.generated.ts")
GO_PATH = Path("services/gateway-go/commercial_contract_generated.go")
ENTITLEMENT_POLICY_PATH = Path("services/gateway-go/entitlement_policy.go")
LAUNCH_CONFIG_PATH = Path("launch_service/config/contextlattice.launch.json")
STATIC_PAGE_PATHS = (
    Path("docs/public_overview/premium.html"),
    Path("docs/public_overview/index.html"),
    Path("docs/public_overview/index-orb-white.html"),
    Path("docs/public_overview/llms.txt"),
    Path("docs/public_overview/cli.html"),
    Path("docs/public_overview/installation.html"),
)

HTML_BEGIN = "<!-- BEGIN GENERATED COMMERCIAL TRUTH: {name} -->"
HTML_END = "<!-- END GENERATED COMMERCIAL TRUTH: {name} -->"
TEXT_BEGIN = "# BEGIN GENERATED COMMERCIAL TRUTH: {name}"
TEXT_END = "# END GENERATED COMMERCIAL TRUTH: {name}"
MERMAID_BEGIN = "%% BEGIN GENERATED COMMERCIAL TRUTH: {name}"
MERMAID_END = "%% END GENERATED COMMERCIAL TRUTH: {name}"
VISIBLE_PUBLIC_FLOW = re.compile(
    r"(<div><span>Agent or app</span><i>[^<]+</i><span>Public v)"
    r"(\d+\.\d+)(</span><i>[^<]+</i><span>Gateway :8075</span></div>)"
)


class ContractError(ValueError):
    pass


def canonical_json_bytes(payload: Any) -> bytes:
    return json.dumps(payload, ensure_ascii=True, separators=(",", ":"), sort_keys=True).encode("utf-8")


def contract_sha256(contract: dict[str, Any]) -> str:
    return hashlib.sha256(canonical_json_bytes(contract)).hexdigest()


def entitlement_contract(contract: dict[str, Any]) -> dict[str, Any]:
    """Return runtime billing/entitlement truth without release-proof posture."""
    payload = copy.deepcopy(contract)
    payload.pop("release_availability", None)
    return payload


def load_contract(root: Path) -> dict[str, Any]:
    path = root / CONTRACT_PATH
    try:
        payload = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as exc:
        raise ContractError(f"cannot load {CONTRACT_PATH}: {exc}") from exc
    if not isinstance(payload, dict):
        raise ContractError("commercial contract must be a JSON object")
    validate_contract(payload)
    return payload


def require_string(obj: dict[str, Any], key: str, where: str) -> str:
    value = obj.get(key)
    if not isinstance(value, str) or not value.strip():
        raise ContractError(f"{where}.{key} must be a non-empty string")
    return value.strip()


def validate_optional_limit(value: Any, where: str) -> None:
    if value is None:
        return
    if isinstance(value, bool) or not isinstance(value, int) or value < 0:
        raise ContractError(f"{where} must be null or a non-negative integer")


def validate_contract(contract: dict[str, Any]) -> None:
    if contract.get("schema_id") != "contextlattice_commercial_truth.v1":
        raise ContractError("schema_id must be contextlattice_commercial_truth.v1")
    if contract.get("schema_version") != 1 or contract.get("contract_version") != 1:
        raise ContractError("schema_version and contract_version must both be 1")

    product = contract.get("product")
    if not isinstance(product, dict):
        raise ContractError("product must be an object")
    version = require_string(product, "version", "product")
    if product["version"] != version or not re.fullmatch(
        r"(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)", version
    ):
        raise ContractError("product.version must be strict semver without a prefix")
    if require_string(product, "stable_tag", "product") != f"v{version}" or product["stable_tag"] != f"v{version}":
        raise ContractError("product.stable_tag must equal v<product.version>")
    expected_train = ".".join(version.split(".")[:2])
    if require_string(product, "release_train", "product") != expected_train or product["release_train"] != expected_train:
        raise ContractError("product.release_train must equal the major.minor version")
    if product.get("primary_interface") != "cli":
        raise ContractError("product.primary_interface must be cli")
    if product.get("category") != "local_first_agent_intelligence_layer":
        raise ContractError("product.category must be local_first_agent_intelligence_layer")
    require_string(product, "canonical_description", "product")
    if product.get("companion_interfaces") != ["http", "mcp", "dashboard"]:
        raise ContractError("product.companion_interfaces must be http, mcp, dashboard")
    official_urls = product.get("official_urls")
    if not isinstance(official_urls, dict):
        raise ContractError("product.official_urls must be an object")
    for key in ("repository", "website", "documentation"):
        value = require_string(official_urls, key, "product.official_urls")
        if not value.startswith("https://"):
            raise ContractError(f"product.official_urls.{key} must use https")
    source_licenses = product.get("source_licenses")
    if not isinstance(source_licenses, dict):
        raise ContractError("product.source_licenses must be an object")
    if source_licenses.get("public") != {
        "spdx": "Apache-2.0",
        "label": "Apache License 2.0",
    }:
        raise ContractError("product.source_licenses.public must declare Apache-2.0")
    if source_licenses.get("commercial") != {
        "spdx": "BUSL-1.1",
        "label": "Business Source License 1.1",
        "change_license": "Apache-2.0",
    }:
        raise ContractError("product.source_licenses.commercial must declare BUSL-1.1 with Apache-2.0 change license")
    expected_pillars = [
        "durable_continuity",
        "explainable_adaptive_retrieval",
        "portable_context",
        "verified_skill_evolution",
        "privacy_bounded_aggregate_signal",
    ]
    if product.get("public_pillars") != expected_pillars:
        raise ContractError("product.public_pillars must match the canonical ordered v4 pillars")
    if product.get("python_role") != "build_and_development_tooling_only":
        raise ContractError("Python must be declared as build and development tooling only")

    currency = contract.get("currency")
    if currency != "USD":
        raise ContractError("currency must be USD")

    features = contract.get("features")
    if not isinstance(features, list) or not features:
        raise ContractError("features must be a non-empty array")
    feature_ids: set[str] = set()
    for index, feature in enumerate(features):
        where = f"features[{index}]"
        if not isinstance(feature, dict):
            raise ContractError(f"{where} must be an object")
        feature_id = require_string(feature, "id", where)
        if not re.fullmatch(r"[a-z][a-z0-9_]*", feature_id):
            raise ContractError(f"{where}.id must be a stable snake_case identifier")
        if feature_id in feature_ids:
            raise ContractError(f"duplicate feature id: {feature_id}")
        feature_ids.add(feature_id)
        require_string(feature, "buyer_label", where)
        require_string(feature, "description", where)

    release_availability = contract.get("release_availability")
    if not isinstance(release_availability, dict):
        raise ContractError("release_availability must be an object")
    frontier_feature_ids = {feature_id for feature_id in feature_ids if feature_id.startswith("frontier_")}
    if set(release_availability) != frontier_feature_ids:
        raise ContractError(
            "release_availability must exactly cover Frontier features: "
            f"{sorted(frontier_feature_ids)}"
        )
    allowed_release_postures = {
        ("controlled_activation_preview", "IN_PROGRESS", "UNPROVEN", False),
        ("generally_available", "PASS", "PROVEN", True),
    }
    for feature_id, posture in release_availability.items():
        where = f"release_availability.{feature_id}"
        if not isinstance(posture, dict):
            raise ContractError(f"{where} must be an object")
        observed = (
            require_string(posture, "availability", where),
            require_string(posture, "release_gate", where),
            require_string(posture, "release_decision", where),
            posture.get("production_proven"),
        )
        if observed not in allowed_release_postures:
            raise ContractError(f"{where} contains an unsupported or contradictory release posture: {observed!r}")

    plans = contract.get("plans")
    if not isinstance(plans, list) or not plans:
        raise ContractError("plans must be a non-empty array")
    plan_ids: set[str] = set()
    paid_plan_ids: set[str] = set()
    for index, plan in enumerate(plans):
        where = f"plans[{index}]"
        if not isinstance(plan, dict):
            raise ContractError(f"{where} must be an object")
        plan_id = require_string(plan, "id", where)
        if not re.fullmatch(r"[a-z][a-z0-9_-]*", plan_id):
            raise ContractError(f"{where}.id must be a stable lowercase identifier")
        if plan_id in plan_ids:
            raise ContractError(f"duplicate plan id: {plan_id}")
        plan_ids.add(plan_id)
        require_string(plan, "buyer_label", where)
        require_string(plan, "description", where)
        if not isinstance(plan.get("paid"), bool) or not isinstance(plan.get("self_serve_purchasable"), bool):
            raise ContractError(f"{where} paid and self_serve_purchasable must be booleans")
        if plan["paid"]:
            paid_plan_ids.add(plan_id)

        pricing = plan.get("pricing")
        if not isinstance(pricing, dict) or not isinstance(pricing.get("custom"), bool):
            raise ContractError(f"{where}.pricing must declare custom as a boolean")
        monthly = pricing.get("monthly_usd")
        annual = pricing.get("annual_usd")
        if pricing["custom"]:
            if monthly is not None or annual is not None or plan["self_serve_purchasable"]:
                raise ContractError(f"{where} custom pricing must be null and not self-serve")
        else:
            for key, value in (("monthly_usd", monthly), ("annual_usd", annual)):
                if isinstance(value, bool) or not isinstance(value, int) or value < 0:
                    raise ContractError(f"{where}.pricing.{key} must be a non-negative integer")

        limits = plan.get("limits")
        if not isinstance(limits, dict):
            raise ContractError(f"{where}.limits must be an object")
        expected_limits = {"max_api_keys", "max_projects", "max_write_bytes", "included_seats"}
        if set(limits) != expected_limits:
            raise ContractError(f"{where}.limits must contain exactly {sorted(expected_limits)}")
        for key, value in limits.items():
            validate_optional_limit(value, f"{where}.limits.{key}")

        assigned = plan.get("feature_ids")
        if not isinstance(assigned, list) or not assigned:
            raise ContractError(f"{where}.feature_ids must be a non-empty array")
        if len(assigned) != len(set(assigned)):
            raise ContractError(f"{where}.feature_ids contains duplicates")
        unknown = sorted(set(assigned) - feature_ids)
        if unknown:
            raise ContractError(f"{where}.feature_ids contains unknown ids: {unknown}")

    aliases = contract.get("aliases")
    if not isinstance(aliases, dict):
        raise ContractError("aliases must be an object")
    exact = aliases.get("exact")
    patterns = aliases.get("patterns")
    if not isinstance(exact, dict) or not isinstance(patterns, list):
        raise ContractError("aliases.exact must be an object and aliases.patterns must be an array")
    for alias, target in exact.items():
        if not isinstance(alias, str) or not alias or target not in plan_ids:
            raise ContractError(f"invalid exact plan alias: {alias!r} -> {target!r}")
    required_exact_aliases = {"pro": "operator", "business": "team"}
    for alias, target in required_exact_aliases.items():
        if exact.get(alias) != target:
            raise ContractError(f"required legacy alias is missing: {alias} -> {target}")
    enterprise_pattern_found = False
    for index, row in enumerate(patterns):
        if not isinstance(row, dict):
            raise ContractError(f"aliases.patterns[{index}] must be an object")
        pattern = require_string(row, "pattern", f"aliases.patterns[{index}]")
        target = require_string(row, "target", f"aliases.patterns[{index}]")
        if target not in plan_ids:
            raise ContractError(f"aliases.patterns[{index}] targets unknown plan {target}")
        try:
            re.compile(pattern)
        except re.error as exc:
            raise ContractError(f"aliases.patterns[{index}] has invalid regex: {exc}") from exc
        if target == "enterprise" and re.fullmatch(pattern, "enterprise-seats-100"):
            enterprise_pattern_found = True
    if not enterprise_pattern_found:
        raise ContractError("a legacy enterprise-seats-* alias pattern is required")

    route_contract = contract.get("paid_route_contract")
    if not isinstance(route_contract, dict):
        raise ContractError("paid_route_contract must be an object")
    if route_contract.get("feature_id") not in feature_ids:
        raise ContractError("paid_route_contract.feature_id must reference a declared feature")
    eligible = route_contract.get("eligible_plan_ids")
    if not isinstance(eligible, list) or not eligible:
        raise ContractError("paid_route_contract.eligible_plan_ids must be a non-empty array")
    if set(eligible) - paid_plan_ids:
        raise ContractError("paid routes may only reference declared paid plans")
    roles = route_contract.get("allowed_roles")
    if not isinstance(roles, list) or not roles or any(not isinstance(role, str) or not role for role in roles):
        raise ContractError("paid_route_contract.allowed_roles must be non-empty strings")
    routes = route_contract.get("routes")
    if not isinstance(routes, list) or not routes or len(routes) != len(set(routes)):
        raise ContractError("paid_route_contract.routes must be a unique, non-empty array")
    for route in routes:
        if not isinstance(route, str) or not route.startswith("/") or " " in route:
            raise ContractError(f"invalid protected route: {route!r}")

    feature_route_contracts = contract.get("paid_feature_route_contracts")
    if not isinstance(feature_route_contracts, list) or not feature_route_contracts:
        raise ContractError("paid_feature_route_contracts must be a non-empty array")
    feature_route_seen: set[str] = set()
    generic_routes = set(routes)
    generic_roles = set(route_contract["allowed_roles"])
    for index, row in enumerate(feature_route_contracts):
        where = f"paid_feature_route_contracts[{index}]"
        if not isinstance(row, dict):
            raise ContractError(f"{where} must be an object")
        feature_id = require_string(row, "feature_id", where)
        if feature_id not in feature_ids or feature_id == route_contract.get("feature_id"):
            raise ContractError(f"{where}.feature_id must reference a distinct declared feature")
        row_eligible = row.get("eligible_plan_ids")
        expected_eligible = {plan["id"] for plan in plans if feature_id in plan["feature_ids"]}
        if not isinstance(row_eligible, list) or set(row_eligible) != expected_eligible or set(row_eligible) - paid_plan_ids:
            raise ContractError(f"{where}.eligible_plan_ids must exactly match paid plans carrying {feature_id}")
        row_roles = row.get("allowed_roles")
        if not isinstance(row_roles, list) or not row_roles or any(not isinstance(role, str) or not role for role in row_roles):
            raise ContractError(f"{where}.allowed_roles must be non-empty strings")
        if not set(row_roles).issubset(generic_roles):
            raise ContractError(f"{where}.allowed_roles must be a subset of paid_route_contract.allowed_roles")
        row_routes = row.get("routes")
        if not isinstance(row_routes, list) or not row_routes or len(row_routes) != len(set(row_routes)):
            raise ContractError(f"{where}.routes must be a unique, non-empty array")
        for route in row_routes:
            if route not in generic_routes:
                raise ContractError(f"{where} route is absent from paid_route_contract.routes: {route!r}")
            if route in feature_route_seen:
                raise ContractError(f"feature-specific paid route is assigned more than once: {route!r}")
            feature_route_seen.add(route)


def public_payload(contract: dict[str, Any]) -> dict[str, Any]:
    payload = copy.deepcopy(contract)
    payload["contract_sha256"] = contract_sha256(entitlement_contract(contract))
    payload["commercial_truth_sha256"] = contract_sha256(contract)
    serialized = json.dumps(payload, ensure_ascii=True)
    forbidden = ("/Users/", "/Volumes/", "file://", "~/.", "BEGIN PRIVATE KEY", "password=")
    for token in forbidden:
        if token.lower() in serialized.lower():
            raise ContractError(f"public commercial truth contains forbidden private or secret token: {token}")
    return payload


def entitlement_payload(contract: dict[str, Any]) -> dict[str, Any]:
    payload = entitlement_contract(contract)
    payload["contract_sha256"] = contract_sha256(payload)
    return payload


def go_runtime_payload(contract: dict[str, Any], include_entitled_runtime: bool) -> dict[str, Any]:
    """Keep buyer truth public without compiling absent paid features into the OSS gateway."""
    payload = entitlement_payload(contract)
    if include_entitled_runtime:
        return payload

    omitted_features = {
        "frontier_delta_packet_automation",
        "frontier_shared_proof_timeline",
    }
    omitted_routes = {
        "/memory/agent-packet/shared",
        "/memory/agent-proof-timeline/shared",
        "/memory/agent-proof-timeline/shared/lifecycle",
    }
    payload["features"] = [
        feature for feature in payload["features"] if feature["id"] not in omitted_features
    ]
    for plan in payload["plans"]:
        plan["feature_ids"] = [
            feature_id for feature_id in plan["feature_ids"] if feature_id not in omitted_features
        ]
    payload["paid_route_contract"]["routes"] = [
        route for route in payload["paid_route_contract"]["routes"] if route not in omitted_routes
    ]
    payload["paid_feature_route_contracts"] = [
        row for row in payload["paid_feature_route_contracts"] if row["feature_id"] not in omitted_features
    ]
    return payload


def render_typescript(contract: dict[str, Any]) -> str:
    payload = entitlement_payload(contract)
    plan_ids = " | ".join(json.dumps(plan["id"]) for plan in contract["plans"])
    serialized = json.dumps(payload, ensure_ascii=True, indent=2)
    return f'''// Code generated by scripts/generate_commercial_truth.py; DO NOT EDIT.

export type CommercialPlanId = {plan_ids};

export const COMMERCIAL_CONTRACT_SHA256 = {json.dumps(payload["contract_sha256"])};
export const COMMERCIAL_TRUTH = {serialized} as const;
export const COMMERCIAL_PLANS = COMMERCIAL_TRUTH.plans;

const commercialPlanIds = new Set<string>(COMMERCIAL_PLANS.map((plan) => plan.id));
const commercialPlanAliases = COMMERCIAL_TRUTH.aliases.exact as Record<string, CommercialPlanId>;

export function normalizeCommercialPlanId(input: unknown): CommercialPlanId | null {{
  const raw = String(input || "").trim().toLowerCase();
  if (!raw) return null;
  if (commercialPlanIds.has(raw)) return raw as CommercialPlanId;
  const exact = commercialPlanAliases[raw];
  if (exact) return exact;
  for (const alias of COMMERCIAL_TRUTH.aliases.patterns) {{
    if (new RegExp(alias.pattern).test(raw)) return alias.target as CommercialPlanId;
  }}
  return null;
}}

export function commercialPlanById(input: unknown) {{
  const planId = normalizeCommercialPlanId(input);
  return planId ? COMMERCIAL_PLANS.find((plan) => plan.id === planId) || null : null;
}}
'''


def go_string(value: str) -> str:
    return json.dumps(value, ensure_ascii=True)


def go_optional_int(value: int | None) -> str:
    return "nil" if value is None else f"commercialTruthInt({value})"


def go_string_slice(values: list[str]) -> str:
    return "[]string{" + ", ".join(go_string(value) for value in values) + "}"


def render_go(contract: dict[str, Any], include_entitled_runtime: bool) -> str:
    payload = go_runtime_payload(contract, include_entitled_runtime)
    plan_rows: list[str] = []
    plan_key_width = max(len(go_string(plan["id"]) + ":") for plan in payload["plans"])
    for plan in payload["plans"]:
        pricing = plan["pricing"]
        limits = plan["limits"]
        key = go_string(plan["id"]) + ":"
        plan_rows.append(
            "\t"
            + key.ljust(plan_key_width + 1)
            + "{"
            + f"ID: {go_string(plan['id'])}, BuyerLabel: {go_string(plan['buyer_label'])}, "
            + f"Description: {go_string(plan['description'])}, Paid: {str(plan['paid']).lower()}, "
            + f"SelfServePurchasable: {str(plan['self_serve_purchasable']).lower()}, "
            + f"MonthlyUSD: {go_optional_int(pricing['monthly_usd'])}, AnnualUSD: {go_optional_int(pricing['annual_usd'])}, "
            + f"CustomPricing: {str(pricing['custom']).lower()}, "
            + "Limits: commercialTruthLimits{"
            + f"MaxAPIKeys: {go_optional_int(limits['max_api_keys'])}, MaxProjects: {go_optional_int(limits['max_projects'])}, "
            + f"MaxWriteBytes: {go_optional_int(limits['max_write_bytes'])}, IncludedSeats: {go_optional_int(limits['included_seats'])}"
            + "}, "
            + f"FeatureIDs: {go_string_slice(plan['feature_ids'])}"
            + "},"
        )
    alias_width = max(len(go_string(alias) + ":") for alias in payload["aliases"]["exact"])
    alias_rows = [
        "\t" + (go_string(alias) + ":").ljust(alias_width + 1) + go_string(target) + ","
        for alias, target in payload["aliases"]["exact"].items()
    ]
    pattern_rows = [
        "\t{Pattern: regexp.MustCompile(" + go_string(row["pattern"]) + "), Target: " + go_string(row["target"]) + "},"
        for row in payload["aliases"]["patterns"]
    ]
    route_rows = [f"\t{go_string(route)}," for route in payload["paid_route_contract"]["routes"]]
    feature_routes = [
        (route, row)
        for row in payload["paid_feature_route_contracts"]
        for route in row["routes"]
    ]
    feature_route_key_width = max(len(go_string(route) + ":") for route, _ in feature_routes)
    feature_route_rows = [
        "\t"
        + (go_string(route) + ":").ljust(feature_route_key_width + 1)
        + "{FeatureID: "
        + go_string(row["feature_id"])
        + ", EligiblePlanIDs: "
        + go_string_slice(row["eligible_plan_ids"])
        + ", AllowedRoles: "
        + go_string_slice(row["allowed_roles"])
        + "},"
        for route, row in feature_routes
    ]
    return f'''// Code generated by scripts/generate_commercial_truth.py; DO NOT EDIT.

package main

import (
\t"regexp"
\t"strings"
)

const commercialTruthSchemaID = {go_string(payload["schema_id"])}
const commercialTruthProductVersion = {go_string(payload["product"]["version"])}
const commercialTruthStableTag = {go_string(payload["product"]["stable_tag"])}
const commercialTruthReleaseTrain = {go_string(payload["product"]["release_train"])}
const commercialTruthContractSHA256 = {go_string(payload["contract_sha256"])}

type commercialTruthLimits struct {{
\tMaxAPIKeys    *int
\tMaxProjects   *int
\tMaxWriteBytes *int
\tIncludedSeats *int
}}

type commercialTruthPlan struct {{
\tID                   string
\tBuyerLabel           string
\tDescription          string
\tPaid                 bool
\tSelfServePurchasable bool
\tMonthlyUSD           *int
\tAnnualUSD            *int
\tCustomPricing        bool
\tLimits               commercialTruthLimits
\tFeatureIDs           []string
}}

type commercialTruthAliasPattern struct {{
\tPattern *regexp.Regexp
\tTarget  string
}}

type commercialTruthFeatureRouteRequirement struct {{
	FeatureID       string
	EligiblePlanIDs []string
	AllowedRoles    []string
}}

func commercialTruthInt(value int) *int {{ return &value }}

var commercialTruthPlans = map[string]commercialTruthPlan{{
{chr(10).join(plan_rows)}
}}

var commercialTruthPlanAliases = map[string]string{{
{chr(10).join(alias_rows)}
}}

var commercialTruthPlanAliasPatterns = []commercialTruthAliasPattern{{
{chr(10).join(pattern_rows)}
}}

var commercialTruthProtectedPaidRoutes = []string{{
{chr(10).join(route_rows)}
}}

var commercialTruthPaidRouteEligiblePlans = {go_string_slice(contract["paid_route_contract"]["eligible_plan_ids"])}
var commercialTruthPaidRouteAllowedRoles = {go_string_slice(contract["paid_route_contract"]["allowed_roles"])}

var commercialTruthPaidFeatureRouteRequirements = map[string]commercialTruthFeatureRouteRequirement{{
{chr(10).join(feature_route_rows)}
}}

func commercialTruthPaidRouteRequiredFeature(path string) string {{
	return commercialTruthPaidFeatureRouteRequirements[strings.TrimSpace(path)].FeatureID
}}

func normalizeCommercialTruthPlanID(raw string) string {{
\tplan := strings.ToLower(strings.TrimSpace(raw))
\tif plan == "" {{
\t\treturn ""
\t}}
\tif _, ok := commercialTruthPlans[plan]; ok {{
\t\treturn plan
\t}}
\tif target, ok := commercialTruthPlanAliases[plan]; ok {{
\t\treturn target
\t}}
\tfor _, alias := range commercialTruthPlanAliasPatterns {{
\t\tif alias.Pattern.MatchString(plan) {{
\t\t\treturn alias.Target
\t\t}}
\t}}
\treturn ""
}}
'''


def marker_tokens(name: str, text_style: bool = False, mermaid_style: bool = False) -> tuple[str, str]:
    if text_style and mermaid_style:
        raise ContractError("generated marker cannot use text and Mermaid styles together")
    if text_style:
        return TEXT_BEGIN.format(name=name), TEXT_END.format(name=name)
    if mermaid_style:
        return MERMAID_BEGIN.format(name=name), MERMAID_END.format(name=name)
    return HTML_BEGIN.format(name=name), HTML_END.format(name=name)


def marker_block(
    name: str,
    body: str,
    indent: str = "",
    text_style: bool = False,
    mermaid_style: bool = False,
) -> str:
    begin, end = marker_tokens(name, text_style=text_style, mermaid_style=mermaid_style)
    lines = [f"{indent}{begin}"]
    lines.extend(f"{indent}{line}" if line else "" for line in body.splitlines())
    lines.append(f"{indent}{end}")
    return "\n".join(lines)


def replace_existing_marker(
    text: str,
    name: str,
    replacement: str,
    text_style: bool = False,
    mermaid_style: bool = False,
) -> tuple[str, bool]:
    begin, end = marker_tokens(name, text_style=text_style, mermaid_style=mermaid_style)
    pattern = re.compile(
        r"^[ \t]*" + re.escape(begin) + r".*?^[ \t]*" + re.escape(end),
        re.DOTALL | re.MULTILINE,
    )
    if not pattern.search(text):
        return text, False
    return pattern.sub(replacement, text, count=1), True


def replace_or_bootstrap(
    text: str,
    name: str,
    replacement: str,
    bootstrap: Callable[[str, str], str],
    *,
    text_style: bool = False,
    mermaid_style: bool = False,
) -> str:
    updated, found = replace_existing_marker(
        text,
        name,
        replacement,
        text_style=text_style,
        mermaid_style=mermaid_style,
    )
    return updated if found else bootstrap(text, replacement)


def replace_once(text: str, pattern: str, replacement: str, description: str, flags: int = 0) -> str:
    updated, count = re.subn(pattern, lambda _: replacement, text, count=1, flags=flags)
    if count != 1:
        raise ContractError(f"cannot bootstrap generated marker for {description}")
    return updated


# Keep buyer-facing copy separate from the entitlement contract used by installed runtimes.
# Price, membership and release availability always come from the contract.
PRICING_COPY: dict[str, tuple[str, str]] = {
    "cli_workflows": (
        "Command-line tools",
        "Save context, resume a session, record a correction or check the installation from your terminal.",
    ),
    "local_go_rust_runtime": (
        "Local runtime",
        "Run the Go and Rust components on your own machine without a separate Python service.",
    ),
    "durable_memory": (
        "Project memory",
        "Save notes for a project and retrieve them in a later session.",
    ),
    "staged_retrieval": (
        "Search in stages",
        "Read the first matches while deeper searches continue through configured sources.",
    ),
    "agent_session_context": (
        "Agent handoffs",
        "Give an agent a bounded packet of context, checkpoints and session status.",
    ),
    "dashboard_visibility": (
        "Local dashboard",
        "Check memory, searches, sessions and runtime status.",
    ),
    "premium_artifact_downloads": (
        "Paid downloads",
        "Download the packages available with an active license.",
    ),
    "premium_runtime_keys": (
        "Signed runtime licenses",
        "Verify a signed license offline without contacting the licensing service.",
    ),
    "shared_workspace_controls": (
        "Workspace roles and access",
        "Manage member roles, keys and access in a shared workspace.",
    ),
    "pro_analytics": (
        "Workspace analytics",
        "View analytics for your workspace with an eligible role.",
    ),
    "protected_runtime_operations": (
        "Runtime administration",
        "Use restricted tools for inference, maintenance, policies, skills and connected runtimes.",
    ),
    "scim_token_management": (
        "SCIM tokens",
        "Issue and manage SCIM tokens for your organization.",
    ),
    "frontier_semantic_continuity_automation": (
        "Task matching",
        "Reconnect a renamed task to earlier work automatically when the evidence points to a single match.",
    ),
    "frontier_shared_objective_graph": (
        "Project dependencies",
        "Trace how goals, branches, decisions and outcomes relate. Earlier evidence stays in the history.",
    ),
    "frontier_shared_decision_provenance": (
        "Shared decision reviews",
        "Review, approve and export decision changes with the original supporting evidence.",
    ),
    "frontier_delta_packet_automation": (
        "Cross-device updates",
        "Transfer changes to a previous handoff across devices and workspaces. Use the full packet "
        "when needed.",
    ),
    "frontier_shared_proof_timeline": (
        "Agent activity history",
        "Review and export what an agent saw, changed, corrected and verified in a workspace.",
    ),
    "frontier_verified_utility_ledger": (
        "Verified results and token use",
        "Compare verified results with the context tokens the model saw. Inspect costs, delays and "
        "failures separately.",
    ),
    "frontier_utility_analytics": (
        "Cost by task",
        "Compare costs and verified outcomes across task types and matched groups, including "
        "unsuccessful runs.",
    ),
    "frontier_verified_efficiency_operations": (
        "Efficiency policies",
        "Compare similar runs and withhold efficiency recommendations when the evidence is too weak.",
    ),
    "frontier_retrieval_receipt_governance": (
        "Search decision history",
        "Keep a record of how a shared search selected its evidence.",
    ),
    "frontier_causal_bridge_governance": (
        "Links between workspaces",
        "Review the evidence for cause and effect across workspaces and manage which links agents can use.",
    ),
    "frontier_continuous_counterfactual_eval": (
        "Source impact tests",
        "Schedule tests that remove one source or memory at a time and compare the results.",
    ),
    "frontier_evidence_reputation_activation": (
        "Source reputation",
        "Control when a source’s track record may affect the evidence your workspace uses.",
    ),
    "frontier_continuous_retrieval_regression": (
        "Search regression tests",
        "Turn verified outcomes into proposed tests and review them before they can affect a release.",
    ),
    "frontier_adversarial_defense_operations": (
        "Incident and quarantine controls",
        "Manage workspace reviews, test suites and quarantine rules. Core trust protections stay in place.",
    ),
    "frontier_policy_laboratory_automation": (
        "Policy simulations",
        "Compare, schedule and reverse changes to search and memory retention rules.",
    ),
    "frontier_agent_fit_governance": (
        "Agent profiles",
        "Prepare context from agent profiles and measured results. The selected agent or model runs "
        "outside ContextLattice.",
    ),
    "frontier_portable_continuation_governance": (
        "Handoff permissions",
        "Track permissions, imports and delivery by digest and revoke access in bulk. External tools "
        "run the work.",
    ),
    "frontier_skill_evolution_governance": (
        "Skill reviews",
        "Find repeated successes, review reusable skills, track results and undo changes.",
    ),
    "frontier_continuity_zero_automation": (
        "Session preparation",
        "Prepare the current objective, checkpoint, repository, risks and next step for an external agent.",
    ),
    "recall_response_component_canary_governance": (
        "Staged response rollouts",
        "Test individual parts of a response under an operator policy and keep a record for rollback.",
    ),
    "frontier_aggregate_signal": (
        "Local statistics",
        "Preview Aggregate Signal locally or opt out. Small groups are suppressed. Raw notes and "
        "prompts stay local.",
    ),
    "frontier_private_aggregate_learning": (
        "Learning from group statistics",
        "Review how a workspace learns from group statistics. Production use is blocked until "
        "independent privacy and utility reviews pass.",
    ),
}


def pricing_copy(feature: dict[str, Any]) -> tuple[str, str]:
    return PRICING_COPY.get(feature["id"], (feature["buyer_label"], feature["description"]))


def feature_labels(contract: dict[str, Any]) -> dict[str, str]:
    labels: dict[str, str] = {}
    availability = contract["release_availability"]
    for feature in contract["features"]:
        label, _ = pricing_copy(feature)
        posture = availability.get(feature["id"], {})
        if posture.get("availability") == "controlled_activation_preview":
            label += " (controlled preview)"
        labels[feature["id"]] = label
    return labels


def render_price_overview(contract: dict[str, Any]) -> str:
    rows = [
        '<table class="price-overview" aria-label="Plan prices in US dollars">',
        '  <thead><tr><th scope="col">Plan</th><th scope="col">Seats</th>'
        '<th scope="col">Monthly</th><th scope="col">Annual</th></tr></thead>',
        "  <tbody>",
    ]
    for plan in contract["plans"]:
        label = html.escape(plan["buyer_label"])
        anchor = html.escape(plan["id"], quote=True)
        pricing = plan["pricing"]
        fees = ["Quote" if pricing["custom"] else f"${pricing[key]:,}" for key in ("monthly_usd", "annual_usd")]
        rows.extend([
            "    <tr>",
            f'      <th scope="row"><a href="#plan-{anchor}">{label}</a></th>',
            f'      <td>{plan["limits"]["included_seats"]}</td>',
            f'      <td>{fees[0]}</td><td>{fees[1]}</td>',
            "    </tr>",
        ])
    rows.extend(["  </tbody>", "</table>"])
    return "\n".join(rows)


def render_plan_limits(plan: dict[str, Any]) -> str:
    if not plan["paid"]:
        return '    <p class="plan-limits">Local use on your machine. No hosted workspace required.</p>'
    limits = plan["limits"]
    rows = ['    <dl class="plan-limits">']
    for label, key in (("Projects", "max_projects"), ("Active API keys", "max_api_keys"), ("Bytes per write", "max_write_bytes")):
        value = limits[key]
        limit = "No plan cap" if value is None else f"{value:,}"
        rows.append(f"      <div><dt>{label}</dt><dd>{limit}</dd></div>")
    rows.append("    </dl>")
    return "\n".join(rows)


def render_plan_price(plan: dict[str, Any]) -> str:
    if plan["pricing"]["custom"]:
        return "Custom<small>Configured with sales</small>"
    monthly = plan["pricing"]["monthly_usd"]
    annual = plan["pricing"]["annual_usd"]
    if monthly == 0 and annual == 0:
        return "$0<small>Local-first core</small>"
    return (
        f"${monthly}<small>per month&nbsp; · &nbsp;${annual} annually</small>"
    )


def render_plan_terms(plan: dict[str, Any]) -> str:
    count = plan["limits"]["included_seats"]
    term = f"{count} included {'seat' if count == 1 else 'seats'}"
    pricing = plan["pricing"]
    if not plan["paid"]:
        extra = "No account required"
    elif pricing["custom"]:
        extra = "Confirm seats and key limits in your quote"
    else:
        savings = round(12 * pricing["monthly_usd"] - pricing["annual_usd"], 2)
        extra = f"Save ${savings:g} vs. 12 monthly payments" if savings > 0 else "Annual billing available"
    return f'    <p class="plan-terms"><strong>{term}</strong><small>{extra}</small></p>'


def render_pilot_link(plan: dict[str, Any]) -> str:
    label = plan["buyer_label"]
    subject = f"ContextLattice {label} pilot"
    url = "mailto:hello@contextlattice.io?" + urlencode({"subject": subject}, quote_via=quote)
    return (
        f'    <a class="plan-draft" href="{html.escape(url, quote=True)}">'
        f'Draft a pilot email for {html.escape(label)}</a>'
    )


def render_plan_request(plan: dict[str, Any]) -> str:
    label = plan["buyer_label"]
    query = urlencode({
        "template": "plan-request.yml",
        "plan": label,
        "title": f"[Plan request] {label}",
    })
    url = "https://github.com/sheawinkler/ContextLattice/issues/new?" + query
    return (
        f'    <a class="plan-request" href="{html.escape(url, quote=True)}" '
        f'target="_blank" rel="noreferrer">Ask about {html.escape(label)} on GitHub (public)</a>'
    )


def plan_guide_attributes(plan: dict[str, Any]) -> str:
    pricing = plan["pricing"]
    values = {
        "seats": plan["limits"]["included_seats"],
        "projects": plan["limits"]["max_projects"],
        "keys": plan["limits"]["max_api_keys"],
        "write-bytes": plan["limits"]["max_write_bytes"],
        "monthly": pricing["monthly_usd"],
        "annual": pricing["annual_usd"],
        "features": " ".join(plan["feature_ids"]),
    }
    return " ".join(
        f'data-{key}="{html.escape(str(value), quote=True) if value is not None else ""}"'
        for key, value in values.items()
    )


def render_plan_rows(contract: dict[str, Any]) -> str:
    labels = feature_labels(contract)
    free_plan = next(plan for plan in contract["plans"] if plan["id"] == "free")
    free_features = set(free_plan["feature_ids"])
    rows: list[str] = []
    plan_count = len(contract["plans"])
    for index, plan in enumerate(contract["plans"], start=1):
        plan_id = html.escape(plan["id"], quote=True)
        buyer_label = html.escape(plan["buyer_label"])
        feature_ids = plan["feature_ids"]
        delta_ids = (
            feature_ids
            if not plan["paid"]
            else [feature_id for feature_id in feature_ids if feature_id not in free_features]
        )
        highlight_ids = (delta_ids or feature_ids)[:4]
        highlights = "\n".join(
            f"    <li>{html.escape(labels[feature_id])}</li>"
            for feature_id in highlight_ids
        )
        entitlements = "\n".join(
            f"    <li>{html.escape(labels[feature_id])}</li>"
            for feature_id in feature_ids
        )
        if plan["paid"]:
            action_href = (
                "mailto:hello@contextlattice.io?subject=ContextLattice%20Enterprise"
                if plan["pricing"]["custom"]
                else "https://app.contextlattice.io/billing?" + urlencode({"plan": plan["id"]})
            )
            action_label = "Discuss Enterprise" if plan["pricing"]["custom"] else f"{plan['buyer_label']} billing for existing accounts"
            action_attrs = ' target="_blank" rel="noreferrer"'
            highlight_label = "Included features"
        else:
            action_href = "installation.html"
            action_label = "Install Free"
            action_attrs = ""
            highlight_label = "Core capabilities"
        rows.extend(
            [
                f'<article class="plan-card" id="plan-{plan_id}" data-plan="{plan_id}">',
                '  <div class="plan-cell">',
                f'    <p class="plan-sequence">P{index - 1:02d} / {index:02d} OF {plan_count:02d}</p>',
                f'    <h3 class="plan-title">{buyer_label}</h3>',
                "  </div>",
                '  <div class="plan-cell">',
                f'    <p class="plan-price" {plan_guide_attributes(plan)}>{render_plan_price(plan)}</p>',
                render_plan_terms(plan),
                "  </div>",
                '  <div class="plan-cell">',
                f'    <p class="plan-fit">{html.escape(plan["description"])}</p>',
                render_plan_limits(plan),
                f'    <ul class="plan-highlights" aria-label="{highlight_label}">',
                highlights,
                "    </ul>",
                "  </div>",
                '  <div class="plan-cell plan-action">',
                *([render_pilot_link(plan), render_plan_request(plan)] if plan["paid"] else []),
                f'    <a class="plan-cta" href="{action_href}"{action_attrs}>{html.escape(action_label)}</a>',
                "  </div>",
                '  <details class="plan-entitlements">',
                f"    <summary>All {len(feature_ids)} capabilities</summary>",
                "    <ul>",
                entitlements,
                "    </ul>",
                "  </details>",
                "</article>",
            ]
        )
    return "\n".join(rows)


def render_capability_rows(contract: dict[str, Any]) -> str:
    plans = contract["plans"]
    free_plan = next(plan for plan in plans if plan["id"] == "free")
    free_features = set(free_plan["feature_ids"])
    rows: list[str] = []
    for feature in contract["features"]:
        feature_id = feature["id"]
        eligible = [plan["buyer_label"] for plan in plans if plan["paid"] and feature_id in plan["feature_ids"]]
        label, description = pricing_copy(feature)
        posture = contract["release_availability"].get(feature_id, {})
        preview = posture.get("availability") == "controlled_activation_preview"
        included = "Controlled preview" if preview else "Included"
        state = "is-preview" if preview else "is-included"
        public_label = included if feature_id in free_features else "Not included"
        public_state = state if feature_id in free_features else "is-excluded"
        premium_state = state if eligible else "is-excluded"
        if not eligible:
            premium_label = "Not included"
        elif preview:
            premium_label = "Controlled activation preview: " + ", ".join(eligible)
        elif len(eligible) == sum(plan["paid"] for plan in plans):
            premium_label = included
        else:
            premium_label = ", ".join(eligible)
        status = "preview" if preview else "included"
        rows.extend(
            [
                f'<article class="capability-row" data-feature="{html.escape(feature_id, quote=True)}" '
                f'data-availability="{status}">',
                '  <div class="capability-copy">',
                f"    <h3>{html.escape(label)}</h3>",
                f"    <p>{html.escape(description)}</p>",
                "  </div>",
                '  <div class="capability-availability">',
                f'    <div class="availability-cell {public_state}"><span>Public free</span><strong>{public_label}</strong></div>',
                f'    <div class="availability-cell {premium_state}"><span>Premium</span><strong>{html.escape(premium_label)}</strong></div>',
                "  </div>",
                "</article>",
            ]
        )
    return "\n".join(rows)


def insert_after_pattern(text: str, pattern: str, block: str, description: str) -> str:
    match = re.search(pattern, text)
    if not match:
        raise ContractError(f"cannot bootstrap generated marker for {description}")
    return text[: match.end()] + "\n" + block + text[match.end() :]


def update_premium(text: str, contract: dict[str, Any]) -> str:
    version = contract["product"]["version"]
    intro = marker_block(
        "premium-release",
        f'<p class="muted-note">Current public release: <code>v{version}</code>. Confirm paid availability separately. Use the CLI for local memory and the dashboard for your account.</p>',
        indent="      ",
    )
    text = replace_or_bootstrap(
        text,
        "premium-release",
        intro,
        lambda value, block: insert_after_pattern(
            value,
            r'      <p class="muted-note">Hosted target surface: <code>app\.contextlattice\.io</code></p>',
            block,
            "premium release intro",
        ),
    )

    overview = marker_block("premium-overview", render_price_overview(contract), indent="        ")
    text = replace_or_bootstrap(
        text, "premium-overview", overview,
        lambda value, block: insert_after_pattern(
            value, r'        <h1 id="pricing-title">.*?</h1>', block, "price overview",
        ),
    )

    plans = marker_block("premium-plans", render_plan_rows(contract), indent="            ")
    updated, found = replace_existing_marker(text, "premium-plans", plans)
    if found:
        text = updated
    else:
        anchor = text.find("<h3>Subscription lanes</h3>")
        if anchor < 0:
            raise ContractError("cannot find premium subscription lane table")
        tbody_start = text.find("<tbody>", anchor)
        tbody_end = text.find("</tbody>", tbody_start)
        if tbody_start < 0 or tbody_end < 0:
            raise ContractError("cannot find premium subscription lane tbody")
        content_start = tbody_start + len("<tbody>")
        text = text[:content_start] + "\n" + plans + "\n          " + text[tbody_end:]

    capabilities = marker_block(
        "premium-capabilities",
        render_capability_rows(contract),
        indent="            ",
    )
    updated, found = replace_existing_marker(text, "premium-capabilities", capabilities)
    if found:
        return updated
    anchor = text.find("<h3>Capability deltas</h3>")
    if anchor < 0:
        raise ContractError("cannot find premium capability table")
    tbody_start = text.find("<tbody>", anchor)
    tbody_end = text.find("</tbody>", tbody_start)
    if tbody_start < 0 or tbody_end < 0:
        raise ContractError("cannot find premium capability tbody")
    content_start = tbody_start + len("<tbody>")
    return text[:content_start] + "\n" + capabilities + "\n          " + text[tbody_end:]


def bootstrap_index_card(text: str, title: str, block: str, description: str) -> str:
    pattern = (
        r'(?s)(<h3>'
        + re.escape(title)
        + r'</h3>.*?<ul class="spec-list">[^\S\r\n]*\r?\n)'
        + r'[ \t]*<li><strong>App version lane:</strong>.*?</li>'
    )
    match = re.search(pattern, text)
    if not match:
        raise ContractError(f"cannot bootstrap generated marker for {description}")
    return text[: match.start()] + match.group(1) + block + text[match.end() :]


def update_index(text: str, contract: dict[str, Any], page_key: str) -> str:
    version = contract["product"]["version"]
    train = contract["product"]["release_train"]
    description = contract["product"]["canonical_description"]
    escaped_description = html.escape(description, quote=True)
    title = "Context Lattice | Local-first agent intelligence layer"
    hero_description = (
        "Switch tools or start a fresh chat. Your next agent can pick up the last decision, "
        "see what’s blocked and cite the note that explains why."
        if page_key == "index" else description
    )
    interface_line = (
        "Local CLI · Free core · Optional team workspaces"
        if page_key == "index"
        else "CLI first + durable continuity + evidence receipts + portable context + verified learning"
    )
    install_label = "Install free" if page_key == "index" else "Give your agents continuity"
    identity_replacements = (
        (r"<title>.*?</title>", f"<title>{title}</title>", "document title", 0),
        (
            r'<meta name="description" content="[^"]*" />',
            f'<meta name="description" content="{escaped_description}" />',
            "meta description",
            0,
        ),
        (
            r'<meta property="og:title" content="[^"]*" />',
            f'<meta property="og:title" content="{title}" />',
            "Open Graph title",
            0,
        ),
        (
            r'<meta property="og:description" content="[^"]*" />',
            f'<meta property="og:description" content="{escaped_description}" />',
            "Open Graph description",
            0,
        ),
        (
            r'<meta property="og:image:alt" content="[^"]*" />',
            '<meta property="og:image:alt" content="ContextLattice agent intelligence layer" />',
            "Open Graph image alt",
            0,
        ),
        (
            r'<meta name="twitter:title" content="[^"]*" />',
            f'<meta name="twitter:title" content="{title}" />',
            "Twitter title",
            0,
        ),
        (
            r'<meta name="twitter:description" content="[^"]*" />',
            f'<meta name="twitter:description" content="{escaped_description}" />',
            "Twitter description",
            0,
        ),
        (
            r'      "description": ".*?",',
            f'      "description": {json.dumps(description)},',
            "structured-data description",
            0,
        ),
        (
            r'      "name": "(?:Context Lattice|ContextLattice)",',
            '      "name": "ContextLattice",',
            "structured-data name",
            0,
        ),
        (
            r'      "operatingSystem": ".*?",',
            '      "operatingSystem": "macOS, Linux, Windows (WSL2)",',
            "structured-data operating systems",
            0,
        ),
        (
            r'        <span class="badge">.*?</span>',
            '        <span class="badge">Local-first agent intelligence layer</span>',
            "hero badge",
            0,
        ),
        (
            r'        <p class="sub">.*?</p>',
            f'        <p class="sub">\n          {html.escape(hero_description)}\n        </p>',
            "hero description",
            re.DOTALL,
        ),
        (
            r'        <div class="hero-local">.*?</div>',
            f'        <div class="hero-local">{html.escape(interface_line)}</div>',
            "hero interface line",
            0,
        ),
        (
            r'          <a class="cta primary" href="installation\.html">.*?</a>',
            f'          <a class="cta primary" href="installation.html">{install_label}</a>',
            "primary call to action",
            0,
        ),
    )
    for pattern, replacement, label, flags in identity_replacements:
        text = replace_once(text, pattern, replacement, f"{page_key} {label}", flags=flags)

    if page_key == "index":
        release_sequence = version.split(".", 1)[0]
        text = replace_once(
            text,
            r"      <span><strong>\d+</strong> Current(?: public)?: v\d+\.\d+\.\d+</span>",
            f"      <span><strong>{release_sequence}</strong> Current public: v{version}</span>",
            "index current release truth tape",
        )
        flows = tuple(VISIBLE_PUBLIC_FLOW.finditer(text))
        if len(flows) != 1:
            raise ContractError("index must contain exactly one visible public release flow")
        flow = flows[0]
        text = text[:flow.start(2)] + train + text[flow.end(2):]

    heading = marker_block(
        f"{page_key}-release-heading",
        f"<h3>Public v{train} (current release train)</h3>",
        indent="          ",
    )
    text = replace_or_bootstrap(
        text,
        f"{page_key}-release-heading",
        heading,
        lambda value, block: replace_once(
            value,
            r'          <h3>Public v\d+\.\d+ \(current (?:launch lane|release train)\)</h3>',
            block,
            f"{page_key} release heading",
        ),
    )

    summary_body = "\n".join(
        [
            f'<li><strong>Current public release:</strong> <code>v{version}</code></li>',
            "<li><strong>Primary interface:</strong> CLI workflows for install, context, resume, remember, finish, correct, and doctor; dashboard, HTTP, and MCP are companion surfaces</li>",
        ]
    )
    summary = marker_block(f"{page_key}-release-summary", summary_body, indent="            ")
    text = replace_or_bootstrap(
        text,
        f"{page_key}-release-summary",
        summary,
        lambda value, block: replace_once(
            value,
            r'            <li><strong>Current public release:</strong>.*?</li>\s*'
            r'            <li><strong>Primary interface:</strong>.*?</li>',
            block,
            f"{page_key} release summary",
            flags=re.DOTALL,
        ),
    )

    diagram = marker_block(
        f"{page_key}-release-diagram",
        f'A[Agent or App] --> B["Public Lane: v{train}"]',
        indent="  ",
        mermaid_style=True,
    )
    text = replace_or_bootstrap(
        text,
        f"{page_key}-release-diagram",
        diagram,
        lambda value, block: replace_once(
            value,
            r'(?:  <!-- BEGIN GENERATED COMMERCIAL TRUTH: '
            + re.escape(f"{page_key}-release-diagram")
            + r' -->\s*)?'
            + r'  A\[Agent or App\] --> B\["Public Lane: v\d+\.\d+"\]'
            + r'(?:\s*  <!-- END GENERATED COMMERCIAL TRUTH: '
            + re.escape(f"{page_key}-release-diagram")
            + r' -->)?',
            block,
            f"{page_key} release diagram",
        ),
        mermaid_style=True,
    )

    card_specs = (
        ("hf", "Hugging Face / Glama lite", f'<li><strong>App version lane:</strong> Public <code>v{train}.x</code></li>'),
        ("lite", "Lite mode", f'<li><strong>App version lane:</strong> Public <code>v{train}.x</code></li>'),
        ("full", "Full mode", f'<li><strong>App version lane:</strong> Public <code>v{train}.x</code> Full</li>'),
    )
    for suffix, title, body in card_specs:
        name = f"{page_key}-deployment-{suffix}"
        block = marker_block(name, body, indent="            ")
        text = replace_or_bootstrap(
            text,
            name,
            block,
            lambda value, replacement, title=title, name=name: bootstrap_index_card(
                value, title, replacement, name
            ),
        )
    return text


def update_llms(text: str, contract: dict[str, Any]) -> str:
    version = contract["product"]["version"]
    description = contract["product"]["canonical_description"]
    positioning_body = "\n".join(
        [
            f"- {description}",
            "- Models reason and harnesses act; ContextLattice preserves the mission, selects the evidence, carries the context, and records what actually worked.",
            "- The CLI is the primary interface. The dashboard, HTTP, and MCP are companion visibility and integration surfaces.",
        ]
    )
    positioning = marker_block("llms-positioning", positioning_body, text_style=True)
    text = replace_or_bootstrap(
        text,
        "llms-positioning",
        positioning,
        lambda value, block: replace_once(
            value,
            r"- Context Lattice is local-first memory infrastructure for AI agents\.\s*"
            r"- Context Lattice complements local AI workspaces:.*?plug into\.",
            block,
            "LLM product positioning",
            flags=re.DOTALL,
        ),
        text_style=True,
    )
    body = (
        f"- Current public release baseline is v{version}. The CLI is the primary product interface; "
        "the dashboard is the visibility and account companion, with HTTP and MCP available for programmatic integration."
    )
    block = marker_block("llms-release", body, text_style=True)
    return replace_or_bootstrap(
        text,
        "llms-release",
        block,
        lambda value, replacement: replace_once(
            value,
            r'- Current public release baseline is v\d+\.\d+\.\d+:.*',
            replacement,
            "llms release",
        ),
        text_style=True,
    )


def update_cli(text: str, contract: dict[str, Any]) -> str:
    version = contract["product"]["version"]
    summary = marker_block(
        "cli-release-summary",
        f'<p class="muted-note">Current public release: <code>v{version}</code>. The CLI is the primary product interface; dashboard, HTTP, and MCP remain companion surfaces.</p>',
        indent="      ",
    )
    text = replace_or_bootstrap(
        text,
        "cli-release-summary",
        summary,
        lambda value, replacement: insert_after_pattern(
            value,
            r'      <p class="sub">Use these commands as the canonical local flow.*?</p>',
            replacement,
            "CLI release summary",
        ),
    )
    body = (
        "contextlattice_claim_write --project contextlattice --subject public-release "
        f"--predicate current_version --object {version} --pretty"
    )
    block = marker_block("cli-release-claim", body, indent="")
    return replace_or_bootstrap(
        text,
        "cli-release-claim",
        block,
        lambda value, replacement: replace_once(
            value,
            r'contextlattice_claim_write --project contextlattice --subject (?:release|public-release) '
            r'--predicate current_version --object \d+\.\d+\.\d+ --pretty',
            replacement,
            "CLI release claim",
        ),
    )


def update_installation(text: str, contract: dict[str, Any]) -> str:
    train = contract["product"]["release_train"]
    sizing_body = "\n".join(
        [
            f'<li><strong>Public <code>v{train}.x</code> Hugging Face / Glama lite:</strong> <code>2-4</code> vCPU, <code>4-8 GB</code> RAM, <code>20-50 GB</code> SSD</li>',
            f'<li><strong>Public <code>v{train}.x</code> local Lite:</strong> <code>2-4</code> vCPU, <code>8-12 GB</code> RAM, <code>25-80 GB</code> SSD</li>',
            f'<li><strong>Public <code>v{train}.x</code> local Lite advanced:</strong> <code>4-6</code> vCPU, <code>12-16 GB</code> RAM, <code>80-140 GB</code> SSD</li>',
            f'<li><strong>Public <code>v{train}.x</code> local Full (no spike-lab):</strong> <code>6-8</code> vCPU, <code>12-20 GB</code> RAM, <code>100-180 GB</code> SSD</li>',
            f'<li><strong>Public <code>v{train}.x</code> local Full + spike-lab:</strong> <code>8-12</code> vCPU, <code>24-32 GB</code> RAM, <code>180-300 GB</code> SSD/NVMe</li>',
        ]
    )
    sizing = marker_block("installation-sizing-release", sizing_body, indent="          ")
    text = replace_or_bootstrap(
        text,
        "installation-sizing-release",
        sizing,
        lambda value, replacement: replace_once(
            value,
            r'          <li><strong>Public <code>v\d+\.\d+\.x</code> Hugging Face / Glama lite:.*?'
            r'          <li><strong>Public <code>v\d+\.\d+\.x</code> local Full \+ spike-lab:.*?</li>',
            replacement,
            "installation sizing release",
            flags=re.DOTALL,
        ),
    )

    card_specs = (
        ("hf", "Hugging Face / Glama lite", f'<li><strong>App version lane:</strong> Public <code>v{train}.x</code></li>'),
        ("lite", "Lite core installation", f'<li><strong>App version lane:</strong> Public <code>v{train}.x</code></li>'),
        ("full", "Full installation", f'<li><strong>App version lane:</strong> Public <code>v{train}.x</code> Full</li>'),
    )
    for suffix, title, body in card_specs:
        name = f"installation-deployment-{suffix}"
        block = marker_block(name, body, indent="            ")
        text = replace_or_bootstrap(
            text,
            name,
            block,
            lambda value, replacement, title=title, name=name: bootstrap_index_card(
                value, title, replacement, name
            ),
        )
    return text


def render_launch_config(root: Path, contract: dict[str, Any]) -> str:
    path = root / LAUNCH_CONFIG_PATH
    try:
        payload = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as exc:
        raise ContractError(f"cannot load {LAUNCH_CONFIG_PATH}: {exc}") from exc
    if not isinstance(payload, dict):
        raise ContractError("launch publication input must be a JSON object")

    product = contract["product"]
    version = product["version"]
    tag = product["stable_tag"]
    train = product["release_train"]
    description = product["canonical_description"]
    repo_url = "{repo_url}"
    docs_url = "{docs_url}"
    primary_url = "{primary_url}"

    payload["category"] = "Local-first Agent Intelligence Layer"
    payload["product_version"] = version
    payload["stable_tag"] = tag
    payload["release_train"] = train
    payload["launch_window"] = f"ContextLattice {tag} release wave (v{train} release train)"
    payload["one_liner"] = description
    payload["primary_cta"] = (
        "Install locally, then use the CLI as the canonical continuity and context path for every agent."
    )

    channels = payload.get("channels")
    if not isinstance(channels, list):
        raise ContractError("launch publication channels must be an array")
    github_channel = next(
        (channel for channel in channels if isinstance(channel, dict) and channel.get("copy_key") == "github_release"),
        None,
    )
    if github_channel is None:
        raise ContractError("launch publication input must include the GitHub release channel")
    github_channel["submission_path"] = (
        f"Publish the lane-approved {tag} release with notes, checksums, provenance, and installers"
    )

    blocks = payload.get("copy_blocks")
    if not isinstance(blocks, dict):
        raise ContractError("launch publication copy_blocks must be an object")
    required_blocks = {
        "github_release",
        "mcp_registry",
        "glama",
        "pulsemcp",
        "mcp_so",
        "product_hunt",
        "show_hn",
        "x_thread",
        "linkedin",
        "reddit",
        "huggingface",
        "futuretools",
        "futurepedia",
        "toolify",
        "devto",
    }
    missing = sorted(required_blocks - set(blocks))
    if missing:
        raise ContractError(f"launch publication input is missing copy blocks: {missing}")

    blocks["github_release"] = {
        "title": f"{{product_name}} {tag}",
        "body": (
            f"ContextLattice {tag} gives every public surface one product truth. The CLI is the primary interface; "
            "the dashboard, HTTP, and MCP are companion surfaces. Durable continuity, explainable retrieval, "
            "portable context, verified skill evolution, and controlled Aggregate Signal now share one generated "
            "contract across source, docs, dashboard, and release proof.\n\n"
            "Aggregate Signal remains a controlled preview: raw memory and prompts stay outside the signal boundary, "
            "and production cohort learning remains blocked pending independent privacy and utility review.\n\n"
            f"Start with the CLI:\n- Docs: {docs_url}\n- Troubleshooting: {{troubleshooting_url}}\n- Repo: {repo_url}"
        ),
    }
    blocks["mcp_registry"] = {
        "title": "Registry listing summary",
        "body": (
            "Name: {product_name}\nCategory: local-first agent intelligence layer\nSummary: CLI-first agent "
            f"continuity and context infrastructure with HTTP and MCP companion surfaces.\nInstall docs: {docs_url}\nRepository: {repo_url}"
        ),
    }
    blocks["glama"] = {
        "title": "Glama listing summary",
        "body": (
            "ContextLattice gives agents durable continuity, explainable retrieval, portable context, verified learning, "
            f"and provenance. The CLI is primary; MCP is a companion integration surface.\n\nPrimary URL: {primary_url}\n"
            "Install: {docs_url}\nTroubleshooting: {troubleshooting_url}"
        ),
    }
    blocks["pulsemcp"] = {
        "title": "PulseMCP listing summary",
        "body": (
            "Local-first intelligence for long-horizon agents.\n\nWhat it does:\n- durable continuity across sessions\n"
            "- explainable, impact-ranked retrieval\n- portable context and provenance\n- outcome-driven learning\n\n"
            f"CLI quickstart: {docs_url}\nRepository: {repo_url}"
        ),
    }
    blocks["mcp_so"] = {
        "title": "MCP.so listing summary",
        "body": (
            "ContextLattice is the local-first intelligence layer beneath agent harnesses and AI workspaces. "
            "Use its CLI first; connect through MCP when a harness needs a programmatic memory and context surface.\n\n"
            "Try it locally with {primary_cta}\nDocs: {docs_url}"
        ),
    }
    blocks["product_hunt"] = {
        "title": "{product_name}",
        "tagline": "Open an agent. The mission is already there.",
        "body": (
            f"{description}\n\nAgents forget. ContextLattice carries the objective, evidence, decisions, skills, "
            "and outcomes across sessions and harnesses without stuffing the whole past into the next prompt.\n\n"
            "What ships:\n- durable continuity and bounded context packs\n- explainable adaptive retrieval with receipts\n"
            "- portable context with provenance\n- verified skill evolution and outcome feedback\n- local-first privacy boundaries\n\n"
            "Start with the CLI: {docs_url}"
        ),
    }
    blocks["show_hn"] = {
        "title": "Show HN: ContextLattice - continuity and explainable retrieval for long-horizon agents",
        "body": (
            "I built ContextLattice because agent work should survive the window. It is a local-first intelligence layer "
            "that preserves mission state, ranks the evidence a task actually needs, carries bounded context across "
            "harnesses, and records which outcomes worked.\n\nThe CLI is the primary interface; HTTP and MCP are "
            "companion surfaces.\n\nQuickstart: {docs_url}\nRepo: {repo_url}\n\nI would value feedback on "
            "retrieval quality, continuity, and operational ergonomics."
        ),
    }
    blocks["x_thread"] = {
        "title": "X launch post",
        "body": (
            f"Open an agent. The mission is already there.\n\nContextLattice {tag} is the local-first intelligence "
            "layer for durable continuity, explainable retrieval, portable context, and verified learning across "
            "harnesses.\n\nCLI first. Raw memory local. Every useful result with receipts.\n\nStart here: {docs_url}"
        ),
    }
    blocks["linkedin"] = {
        "title": "LinkedIn launch post",
        "body": (
            f"ContextLattice {tag} gives long-horizon agent work a durable center. Objectives, evidence, decisions, "
            "context, skills, and outcomes can move across sessions and harnesses without turning every prompt into an "
            "archive dump.\n\nThe CLI is the primary interface. The dashboard makes the proof visible. HTTP and MCP "
            "remain companion integration surfaces.\n\nAggregate Signal stays a controlled preview until independent "
            f"privacy and utility reviews pass.\n\nDocs: {docs_url}\nRepo: {repo_url}"
        ),
    }
    blocks["reddit"] = {
        "title": "Reddit launch variant",
        "body": (
            "Built ContextLattice to stop long-running agents from rebuilding their world every session. It stores "
            "continuity locally, retrieves only high-impact context, explains why evidence was selected, carries signed "
            "context between harnesses, and learns from verified outcomes.\n\nCLI-first quickstart: {docs_url}\n"
            "Repository: {repo_url}"
        ),
    }
    blocks["huggingface"] = {
        "title": "Hugging Face Space card",
        "body": (
            "ContextLattice local-first agent intelligence demo\n\nThis Space demonstrates durable writes, scoped "
            "retrieval, bounded context, and evidence-aware synthesis through the lightweight public lane.\n\n"
            f"Main docs: {docs_url}\nRepository: {repo_url}\nPublic overview: {primary_url}"
        ),
    }
    blocks["futuretools"] = {
        "title": "FutureTools listing summary",
        "body": "{one_liner}\n\nCategory: Agent Intelligence Infrastructure\nPrimary interface: CLI\nTry it: {primary_url}\nInstall: {docs_url}",
    }
    blocks["futurepedia"] = {
        "title": "Futurepedia listing summary",
        "body": "{one_liner}\n\nUse case: durable continuity and high-impact context across agent sessions and harnesses.\nDocs: {docs_url}",
    }
    blocks["toolify"] = {
        "title": "Toolify listing summary",
        "body": "{one_liner}\n\nPrimary interface: CLI\nLaunch command: gmake quickstart\nDocs: {docs_url}\nRepo: {repo_url}",
    }
    blocks["devto"] = {
        "title": "Dev.to deep-dive title",
        "body": (
            "How I built a local-first intelligence layer for durable agent continuity and explainable retrieval\n\n"
            "Structure:\n1) why context windows are not memory\n2) continuity and retrieval contracts\n3) proof, "
            "privacy, and outcome learning\n4) operational lessons\n\nStart here: {docs_url}"
        ),
    }
    return json.dumps(payload, ensure_ascii=True, indent=2) + "\n"


def render_static_page(path: Path, text: str, contract: dict[str, Any]) -> str:
    if path.name == "premium.html":
        return update_premium(text, contract)
    if path.name == "index.html":
        return update_index(text, contract, "index")
    if path.name == "index-orb-white.html":
        return update_index(text, contract, "index-orb-white")
    if path.name == "llms.txt":
        return update_llms(text, contract)
    if path.name == "cli.html":
        return update_cli(text, contract)
    if path.name == "installation.html":
        return update_installation(text, contract)
    raise ContractError(f"unsupported static page: {path}")


def expected_outputs(root: Path, contract: dict[str, Any]) -> dict[Path, str]:
    payload = public_payload(contract)
    outputs: dict[Path, str] = {
        root / PUBLIC_JSON_PATH: json.dumps(payload, ensure_ascii=True, indent=2) + "\n",
        root / TYPESCRIPT_PATH: render_typescript(contract),
        root / GO_PATH: render_go(contract, include_entitled_runtime=(root / ENTITLEMENT_POLICY_PATH).is_file()),
        root / LAUNCH_CONFIG_PATH: render_launch_config(root, contract),
    }
    for relative_path in STATIC_PAGE_PATHS:
        path = root / relative_path
        try:
            current = path.read_text(encoding="utf-8")
        except OSError as exc:
            raise ContractError(f"cannot read static page {relative_path}: {exc}") from exc
        outputs[path] = render_static_page(relative_path, current, contract)
    return outputs


def generate(root: Path, check: bool) -> tuple[bool, list[str]]:
    contract = load_contract(root)
    outputs = expected_outputs(root, contract)
    drift: list[str] = []
    for path, expected in outputs.items():
        current = path.read_text(encoding="utf-8") if path.exists() else None
        if current == expected:
            continue
        relative = str(path.relative_to(root))
        drift.append(relative)
        if not check:
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text(expected, encoding="utf-8")
    return not drift, drift


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check", action="store_true", help="Fail if generated files or marker blocks drift.")
    parser.add_argument("--root", default="", help="Repository root; defaults to the script parent repository.")
    return parser.parse_args()


def main() -> int:
    args = parse_args()
    root = Path(args.root).expanduser().resolve() if args.root else Path(__file__).resolve().parents[1]
    try:
        clean, drift = generate(root, check=args.check)
    except ContractError as exc:
        print(json.dumps({"ok": False, "error": str(exc)}), file=sys.stderr)
        return 1
    payload = {
        "ok": clean if args.check else True,
        "mode": "check" if args.check else "write",
        "contract": str(CONTRACT_PATH),
        "drift": drift,
    }
    stream = sys.stdout if payload["ok"] else sys.stderr
    print(json.dumps(payload, sort_keys=True), file=stream)
    return 0 if payload["ok"] else 1


if __name__ == "__main__":
    raise SystemExit(main())
