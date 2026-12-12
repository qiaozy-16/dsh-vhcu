# VHCU HTTP admission (v1.1.3 security hotfix)

- Date: 2026-12-12
- Scope: browser-facing `/vhcu/*` routes in `lib/index.js`
- Branch: `fix/http-admission`

## Why

VHCU registered `/vhcu/*` on the DSH Web carrier and checked same-origin,
`x-vhcu: 1`, JSON content type, and HMAC frame URLs. It did not use DSH
Connection's Host/Origin/browser-auth gate, so the Market warning could only say
"external pages cannot be ruled out."

## What changed

Every route except `/vhcu/frame` is wrapped once at registration:

```text
connectionRejection(ctx, req)
  -> ctx.get('connection').requestRejection({ headers: req.headers })
  -> 401/403 rejects before the VHCU handler
```

- Host/Origin mismatch and missing browser authentication are rejected by DSH.
- The old VHCU same-origin/`x-vhcu` checks remain in depth.
- If the host has no `connection` service (older host), the wrapper returns 0 and
  the old checks remain in force. No minimum DSH version was raised.
- If the service exists but throws, the request fails closed with 403.

## `/vhcu/frame` exemption

Frame bytes are fetched by DSH attachment readers that do not carry the browser
session cookie. The route is already gated by an HMAC-signed, expiring URL and
therefore acts as a capability, not a browser API. Double-gating it with the
browser cookie would break image delivery. It remains excluded from the wrapper.

## Tests

- Rejection (401) reaches no VHCU handler.
- Allowed admission serves the normal panel state.
- Missing connection keeps same-origin behavior.
- `/vhcu/frame` still rejects an invalid capability (403) without being converted
  to a 401 admission failure.
- Full Node suite: 286/286; Python: 286/286.

## Live smoke (2026-12-12, DSH :57922)

- `GET /vhcu/state` with no credential → **401** `connection admission rejected`
- same GET with `Origin: https://evil.example` → **403**
- same GET with `Host: evil.example` → **403**
- `POST /vhcu/control` with no cookie → **401**
- `POST /vhcu/control` with evil Origin → **403**
- `GET /vhcu/events` with no cookie → **401**
- signed frame URL fetched without a browser cookie → **200 image/png** (43 KB)

The user reported the DSH panel still works after this fix (2026-12-12). An
automated authenticated GET/POST/SSE click-through is still not possible from
the local shell because it cannot mint the DSH browser cookie; the mock suite
covers the allowed path.
