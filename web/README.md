# ReCompiled Steel web lobby

A two-player browser lobby. Enter a nickname, make a room, and share its invite link. Your friend can join with a nickname through the link or by typing the room code. The room stays open while at least one player is connected.

This package covers room discovery and membership. The game runtime, rendering, input synchronization, and fights still require a browser port. These rooms are independent of the native UDP lobby.

## Run

With Node.js 22 or newer, run from this directory:

```sh
npm ci
npm start
```

Open http://localhost:8080. On a public host, serve the Node application behind HTTPS at the domain root. Preserve the original HTTP Host header and forward the WebSocket upgrade on `/room`. Both players need to open the same deployment. The default listen address is `0.0.0.0:8080`. Set `HOST` or `PORT` to override it.

`npm test` checks invite joining, the two-player limit, disconnect cleanup, and static routes.
