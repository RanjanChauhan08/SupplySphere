# Git governance (A10)
- `main` is protected: pull request, 1 review (CODEOWNERS covers `modules/supply/`, migrations, `docs/SECURITY.md`), CI green, no force-push. Set in GitHub → Settings → Branches.
- Branches `feature/<topic>`, `fix/<topic>`, `release/x.y`; conventional commits.
- **Schema changes are versioned:** a NEW numbered file in `apps/api/src/db/migrations/`, never an edit of an applied one (the runner checksums them). The PR template asks for the rollback plan.
- **Domain changes** (stock posting, reservations, approvals, batch states) use the PR template questions and need a review focused on ledger integrity and lock order.
- Releases: tag `vX.Y.Z`; notes in `CHANGELOG.md`.
