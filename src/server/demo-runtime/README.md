# demo-runtime (removable)

Temporary roadshow / local demo-pass gate. **Not production policy.**

## What it does

- Env master switch: `DEMO_MODE=true` or `DEMO_RUNTIME_ALLOWED=true`
- Runtime DB toggle: `AdminRuntimeSetting.key = demo_pass_enabled`
- SUPER admin may flip the runtime toggle in the admin top bar
- All demo bypasses (review force-approve, demo upload/location, complaint/issue overrides, demo datasets) must call this package

## Removal checklist

1. Set env so `DEMO_MODE` / `DEMO_RUNTIME_ALLOWED` are unset
2. Delete this directory `src/server/demo-runtime/`
3. Delete admin API `/api/admin/demo-runtime` and top-bar toggle UI
4. Replace `isDemoSuper` / `isDemoPassForAdmin` call sites with strict paths only (or delete branches)
5. Drop table `AdminRuntimeSetting` (migration)
6. Delete demo-runtime tests

Do not add new `process.env.DEMO_MODE` checks outside this package.
