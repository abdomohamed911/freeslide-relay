# Freeslide relay

The phone running [Freeslide](https://github.com/abdomohamed911/freeslide) dials out to this server and keeps a request open. An AI calls this server and its command reaches the phone, wherever the phone is: mobile data, no port forwarding, no computer in between.

Node, no dependencies.

## How it fits together

```
AI  --HTTPS-->  relay  <--long poll--  phone
```

- The phone asks `GET /phone/poll` with `Authorization: Bearer $PHONE_TOKEN`. The request waits up to 25 seconds for a command, then comes back empty and asks again.
- The phone posts the answer to `POST /phone/result`.
- An AI calls `POST /v1/do` or `POST /v1/goal` with `Authorization: Bearer $AI_KEY` and gets the phone's answer in the same response.

Two different secrets on purpose: the AI key can send commands, the phone token can only answer them, so handing the AI key to a model does not let it pretend to be the phone.

## Endpoints

| Method | Path | Who | What |
| --- | --- | --- | --- |
| GET | `/` | anyone | a page saying whether the phone is connected |
| GET | `/health` | anyone | `{"ok":true}` |
| GET | `/v1/status` | AI key | phone connected, last seen, what it is doing, queue length |
| POST | `/v1/do` | AI key | `{"action":"state"}`, `{"action":"tap","args":{"x":540,"y":1830}}`, waits up to 20s for the answer |
| POST | `/v1/goal` | AI key | `{"text":"open notes and write hello"}`, returns as soon as the phone has it |
| GET | `/phone/poll` | phone token | long poll for the next command |
| POST | `/phone/result` | phone token | the answer to a command |

Actions the phone understands: `state`, `shot`, `tap`, `press`, `long`, `type`, `enter`, `swipe`, `drag`, `scroll`, `key`, `open`, `apps`, `notifications`, `stop`, `goal`. They are the same ones as the app's local API; `GET /` on the phone lists them with arguments.

## Deploy

Environment: `AI_KEY` and `PHONE_TOKEN`. Start command `npm start`. The free plan sleeps after a quiet spell, so the first call after a pause takes about a minute while it wakes.
