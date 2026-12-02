SHELL := /bin/bash
.SHELLFLAGS := -eu -o pipefail -c
.DEFAULT_GOAL := help

PAGES_WORKTREE ?= ../netexterior-pages
export PAGES_WORKTREE

.PHONY: help build-pages preview-pages check-pages deploy push

help:
	@printf '%s\n' \
		'make               Show this help' \
		'make deploy        Build and commit GitHub Pages locally (no push)' \
		'make push          Push the prepared gh-pages commits (no build)' \
		'make build-pages   Build GitHub Pages without publishing' \
		'make preview-pages Preview the existing GitHub Pages build' \
		'make check-pages   Check the publishing worktree without changing it'

build-pages:
	npm run build:pages

preview-pages:
	npm run preview:pages

check-pages:
	@if [[ "$$(git symbolic-ref --short HEAD)" != main ]]; then \
		echo 'Error: run from the main branch.' >&2; \
		exit 1; \
	fi
	@if [[ ! -f "$$PAGES_WORKTREE/.git" ]]; then \
		echo 'Error: publishing worktree is missing; see DEVELOPMENT.md for initial setup.' >&2; \
		exit 1; \
	fi
	@source_git=$$(cd "$$(git rev-parse --git-common-dir)" && pwd -P); \
	pages_git=$$(cd "$$PAGES_WORKTREE" && cd "$$(git rev-parse --git-common-dir)" && pwd -P); \
	if [[ "$$source_git" != "$$pages_git" ]] || \
		[[ "$$(git -C "$$PAGES_WORKTREE" symbolic-ref --short HEAD)" != gh-pages ]]; then \
		echo 'Error: publishing directory must be this repository'\''s gh-pages worktree.' >&2; \
		exit 1; \
	fi
	@status=$$(git -C "$$PAGES_WORKTREE" status --porcelain --untracked-files=all --ignored); \
	if [[ -n "$$status" ]]; then \
		echo 'Error: publishing worktree has local files or changes; resolve them before deploying.' >&2; \
		printf '%s\n' "$$status" >&2; \
		exit 1; \
	fi

deploy: check-pages
	$(MAKE) build-pages
	@for file in index.html ports/index.html .nojekyll; do \
		if [[ ! -f "dist-pages/$$file" ]]; then \
			echo "Error: incomplete build: dist-pages/$$file is missing." >&2; \
			exit 1; \
		fi; \
	done
	$(MAKE) check-pages
	git -C "$$PAGES_WORKTREE" rm -r --ignore-unmatch -- .
	cp -a dist-pages/. "$$PAGES_WORKTREE/"
	git -C "$$PAGES_WORKTREE" add -A
	@if git -C "$$PAGES_WORKTREE" diff --cached --quiet; then \
		echo 'No build changes to commit.'; \
	else \
		git -C "$$PAGES_WORKTREE" diff --cached --stat; \
		git -C "$$PAGES_WORKTREE" commit -m "Update GitHub Pages" \
			-m "Co-authored-by: Copilot <223556219+Copilot@users.noreply.github.com>"; \
	fi
	@echo 'Pages prepared locally. Run make push when ready to publish.'

push: check-pages
	git -C "$$PAGES_WORKTREE" push -u origin gh-pages
