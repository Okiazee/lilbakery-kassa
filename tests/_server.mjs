// Låtsas-Google för att prova delningen för hand: kör skriptet som kassan visar mot tests/_google.mjs
// och svarar på http://127.0.0.1:8795/exec. Används inte av testerna. Start: node tests/_server.mjs
import http from 'node:http';
import { google } from './_google.mjs';

const KEY = 'testnyckel';
const g = google(KEY);
http.createServer((req, res) => {
  const send = (obj) => { res.writeHead(200, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' }); res.end(JSON.stringify(obj)); };
  const url = new URL(req.url, 'http://127.0.0.1');
  if (req.method === 'GET') { try { send(g.fns.doGet({ parameter: Object.fromEntries(url.searchParams) })); } catch (e) { send({ ok: false, error: String(e) }); } return; }
  let body = ''; req.on('data', (c) => { body += c; });
  req.on('end', () => { try { send(g.fns.doPost({ postData: { contents: body } })); } catch (e) { send({ ok: false, error: String(e) }); } });
}).listen(8795, '127.0.0.1', () => console.log('Låtsas-Google lyssnar på http://127.0.0.1:8795/exec, nyckel ' + KEY));
