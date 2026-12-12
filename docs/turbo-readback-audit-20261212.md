# Turbo readback audit (2026-12-12)

## What history says

`turboMode` and `skip_readback` were both introduced in `72ecfd4` (v1.0.0).
They were never wired together beyond this condition:

```js
const skipReadback = settings.turboMode === true && args?.skip_readback === true;
```

`turboMode` alone never skipped `pendingVerify`; it only affected:

- effective humanize profile (`balanced` -> `precise`);
- takeover resume timing.

So this is not a regression that "lost" Turbo readback. The explicit
`skip_readback` flag always skipped **all** verification, not just image reads.

## Current behavior

- normal action: `pendingVerify` is set, next action is blocked until
  `vhcu_get_vision_events` / `vhcu_get_full_frame`;
- Turbo + `skip_readback: true`: no `pendingVerify`, no state check, no image;
- `skip_readback` is ignored when Turbo is off;
- after this audit, destructive hotkeys (`alt+f4`, `ctrl+s`, `delete`) ignore
  `skip_readback` even with Turbo on and still require a later readback.

## Remaining gap

The backlog target is:

- Turbo skips **image** readback only;
- each benign action still gets a cheap state confirmation;
- destructive actions always require full confirmation;
- failures stop the queue.

That state-only confirmation is **not implemented yet**. The current flag still
means "skip everything", so do not advertise it as image-only until the state
check lands.

## Next implementation

1. After a benign Turbo action, call `sys.active_window` or
   `vision.observe({pin:false})` (no image) and record the state;
2. If the state check fails, set `pendingVerify` and require a real readback;
3. Keep destructive actions on the full path;
4. Add a 10-benign-action Turbo test and a failure-stop test.
