# Makefile for warehouse-floor-client: thin wrappers over npm so `make check` works in every fleet repo.
.PHONY: help install lint typecheck test a11y contract prop mutation build check-dist docs check check-all check-fast guide-lint harness-test dev stub-api e2e image
help:
	@echo "targets: install lint typecheck test a11y contract prop mutation build check-dist docs check check-all check-fast guide-lint harness-test dev stub-api e2e image"
install:
	npm ci
lint:
	npm run lint
typecheck:
	npm run typecheck
test:
	npm test
# Accessibility only: axe over every screen state + the floor rules (names, 44px touch targets). See docs/docs/development/testing.md.
a11y:
	npm run test:a11y
# API contract against the producers' OpenAPI (needs fulfillment-execution, inbound-receiving, yard-management, equipment-management checked out beside this repo, or FLOOR_SPEC_DIR=<dir>).
contract:
	FLOOR_CONTRACT_REQUIRED=1 npm run test:contract
# Property-based tests only (fast-check), 2000 runs each; FC_RUNS=50000 make prop is the nightly size. See PBT.md.
prop:
	FC_RUNS=$${FC_RUNS:-2000} npm run test:prop
# Mutation testing (StrykerJS), incremental against reports/stryker-incremental.json. See MUTATION.md.
mutation:
	npm run test:mutation
build:
	npm run build
# The BUILT output: manifest, stamped service worker precache list, offline fallback, bundle budget (needs `make build` first).
check-dist:
	npm run check:dist
# Docusaurus site in docs/ (the CI `docs` job runs the same three steps).
docs:
	cd docs && npm ci && npm run typecheck && npm run build
check: lint typecheck test build check-dist docs
check-all: check
# Fast local gate: the agent Stop hook (scripts/harness/hook.py stop) runs it.
check-fast: lint typecheck

# --- agent harness (harness-template v4) -----------------------------------
guide-lint: ## lint agent guides: skills load, references resolve, context budget
	python3 scripts/harness/guide_lint.py

harness-test: ## unit-test the agent hooks (pre/post/stop) and the red-issue helper
	python3 scripts/harness/test_hook.py
	python3 scripts/harness/test_red_issue.py
	python3 scripts/harness/test_repo_lint.py

# Dev server (:5174) proxying /api to Kong (http://localhost:8000). Override with FLOOR_API_TARGET=...
dev:
	npm run dev
# In-memory stand-in for fulfillment-execution on :8787, shaped from its OpenAPI examples.
# Use with: FLOOR_API_TARGET=http://localhost:8787 make dev
stub-api:
	npm run stub-api
# Drive the station, receiving, yard, equipment and count flows in headless Chromium against E2E_BASE (default http://localhost:5174).
# The equipment flow needs the stub started with STUB_LEASE_MS=20000 (a short lease, so the renewal that explains a released task arrives).
e2e:
	npm run e2e:station
	npm run e2e:receiving
	npm run e2e:yard
	npm run e2e:equipment
	npm run e2e:count
# Needs the sibling checkout: ../warehouse-ui-kit
image:
	docker build --build-context uikit=../warehouse-ui-kit -t warehouse-floor-client .
