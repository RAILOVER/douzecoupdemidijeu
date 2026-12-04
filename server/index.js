'use strict';

const path = require('path');
const http = require('http');
const crypto = require('crypto');
const express = require('express');
const { Server } = require('socket.io');
const { Room, makeCode, QUESTIONS } = require('./game');

const ROOM_IDLE_MS = 5 * 60 * 1000;

function createServer(gameConfig = {}) {
  const app = express();
  const server = http.createServer(app);
  const io = new Server(server);
  const rooms = new Map();

  app.use(express.static(path.join(__dirname, '..', 'public')));
  app.get('/health', (_req, res) => res.json({ ok: true, rooms: rooms.size, questions: QUESTIONS.length }));

  const emit = (socketId, event, payload) => io.to(socketId).emit(event, payload);

  const validId = (id) => typeof id === 'string' && /^[a-zA-Z0-9_-]{8,64}$/.test(id);

  io.on('connection', (socket) => {
    let room = null;
    let playerId = null;

    const ack = (cb, payload) => typeof cb === 'function' && cb(payload);

    const enter = (r, data, cb) => {
      if (room && room !== r) room.removePlayer(playerId);
      playerId = validId(data.playerId) ? data.playerId : crypto.randomUUID();
      room = r;
      const p = r.addPlayer(playerId, data.name, socket.id);
      ack(cb, { ok: true, code: r.code, playerId, status: p.status });
    };

    socket.on('create', (data = {}, cb) => {
      if (!String(data.name || '').trim()) return ack(cb, { ok: false, error: 'Choisis un pseudo.' });
      const code = makeCode(rooms);
      const r = new Room(code, emit, gameConfig);
      rooms.set(code, r);
      enter(r, data, cb);
    });

    socket.on('join', (data = {}, cb) => {
      const code = String(data.code || '').trim().toUpperCase();
      const r = rooms.get(code);
      if (!r) return ack(cb, { ok: false, error: 'Salle introuvable.' });
      const known = validId(data.playerId) && r.players.has(data.playerId);
      if (!known && !String(data.name || '').trim()) return ack(cb, { ok: false, error: 'Choisis un pseudo.' });
      enter(r, data, cb);
    });

    // Accepte (data, cb), (cb) ou (data) et répond toujours à l'accusé de réception.
    const act = (fn) => (...args) => {
      const cb = args.find((a) => typeof a === 'function');
      const data = args[0] && typeof args[0] === 'object' ? args[0] : {};
      if (!room || !playerId) return ack(cb, { error: 'Pas de salle.' });
      const error = fn(data);
      ack(cb, { error: typeof error === 'string' ? error : null });
    };

    socket.on('start', act(() => room.start(playerId)));
    socket.on('answer', act((data) => room.answer(playerId, data.text)));
    socket.on('continue', act(() => room.continue(playerId)));
    socket.on('draft', act((data) => room.draft(playerId, data.text)));
    socket.on('validate', act((data) => room.validate(playerId, data)));
    socket.on('restart', act(() => room.restart(playerId)));
    socket.on('etoile:pick', act((data) => room.etoilePick(playerId, data.cell)));
    socket.on('etoile:propose', act((data) => room.etoilePropose(playerId, data.text)));
    socket.on('leave', act(() => {
      room.removePlayer(playerId);
      room = null;
      playerId = null;
    }));
    socket.on('disconnect', () => {
      if (room) room.disconnect(socket.id);
    });
  });

  const sweeper = setInterval(() => {
    const now = Date.now();
    for (const [code, r] of rooms) {
      if (r.connectedCount() === 0 && now - r.lastActivity > ROOM_IDLE_MS) {
        r.destroy();
        rooms.delete(code);
      }
    }
  }, 30 * 1000);
  sweeper.unref();

  return { app, server, io, rooms };
}

if (require.main === module) {
  const port = Number(process.env.PORT) || 3000;
  const { server } = createServer();
  server.listen(port, () => console.log(`Quiz « Les 12 Coups » prêt sur http://localhost:${port}`));
}

module.exports = { createServer };
