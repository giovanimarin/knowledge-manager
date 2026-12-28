.PHONY: ai-enable ai-disable ai-status setup start stop status logs doctor diagnose smoke backup restore upgrade verify

setup start stop status logs doctor diagnose smoke:
	@bash scripts/local.sh $@

backup restore upgrade:
	@bash scripts/local.sh $@ "$(DIR)"

verify:
	pnpm install --frozen-lockfile
	pnpm verify

ai-enable:
	@bash scripts/local.sh ai-enable "$(ORG)" "$(MODEL)"

ai-disable ai-status:
	@bash scripts/local.sh $@ "$(ORG)"
