// Server stanze: due telefoni entrano con lo stesso codice e il server inoltra
// all'altro tutto quello che riceve (input dei tasti, salvataggi, controlli).
const ALLOWED = ['https://torrefix.github.io', 'http://localhost:8796'];

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    const m = url.pathname.match(/^\/room\/([A-Z0-9]{4,8})$/);
    if (!m) return new Response('Polished Link', { status: 200 });
    if (req.headers.get('Upgrade') !== 'websocket') return new Response('Serve un WebSocket', { status: 426 });
    if (!ALLOWED.includes(req.headers.get('Origin'))) return new Response('Origine non ammessa', { status: 403 });
    return env.ROOMS.get(env.ROOMS.idFromName(m[1])).fetch(req);
  },
};

export class Room {
  constructor(state) {
    this.state = state;
  }

  async fetch() {
    const sockets = this.state.getWebSockets();
    const used = sockets.map((s) => s.deserializeAttachment()?.slot);
    const slot = [0, 1].find((s) => !used.includes(s));
    const [client, server] = Object.values(new WebSocketPair());
    this.state.acceptWebSocket(server);
    if (slot === undefined) {
      server.send(JSON.stringify({ t: 'full' }));
      server.close(4000, 'Stanza piena');
      return new Response(null, { status: 101, webSocket: client });
    }
    server.serializeAttachment({ slot });
    server.send(JSON.stringify({ t: 'joined', slot, others: sockets.length }));
    for (const s of sockets) s.send(JSON.stringify({ t: 'peer-joined' }));
    return new Response(null, { status: 101, webSocket: client });
  }

  webSocketMessage(ws, msg) {
    for (const s of this.state.getWebSockets()) if (s !== ws) s.send(msg);
  }

  webSocketClose(ws) {
    for (const s of this.state.getWebSockets()) {
      if (s !== ws) try { s.send(JSON.stringify({ t: 'peer-left' })); } catch {}
    }
  }

  webSocketError(ws) {
    this.webSocketClose(ws);
  }
}
