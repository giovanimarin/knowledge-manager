.PHONY: setup start stop status logs doctor diagnose smoke backup restore upgrade verify

setup start stop status logs doctor diagnose smoke:
	@bash scripts/local.sh $@

backup restore upgrade:
	@bash scripts/local.sh $@ "$(DIR)"

verify:
	pnpm install --frozen-lockfile
	pnpm verify
