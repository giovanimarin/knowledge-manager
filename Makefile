.PHONY: reactivate sources-enable sources-disable sources-status ai-enable ai-disable ai-status setup start stop status logs doctor diagnose smoke backup restore upgrade verify

setup start stop status logs doctor diagnose smoke:
	@bash scripts/local.sh $@

backup upgrade:
	@bash scripts/local.sh $@ "$(DIR)"

restore:
	@bash scripts/local.sh $@ "$(or $(FILE),$(DIR))" "$(KEY)"

verify:
	pnpm install --frozen-lockfile
	pnpm verify

ai-enable:
	@bash scripts/local.sh ai-enable "$(ORG)" "$(MODEL)"

reactivate:
	@bash scripts/local.sh $@ "$(ORG)"

sources-enable sources-disable:
	@bash scripts/local.sh $@ "$(ORG)" "$(CONNECTOR)"

sources-status ai-disable ai-status:
	@bash scripts/local.sh $@ "$(ORG)"
