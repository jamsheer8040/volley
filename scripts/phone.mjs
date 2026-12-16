// Local testing only: gives phones on the same Wi-Fi an https address for the app running on localhost.
// Phone browsers open the camera only on https. The app itself still believes it is on localhost.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import { networkInterfaces } from 'node:os';
import { fileURLToPath } from 'node:url';
import QRCode from 'qrcode';

const port = 3443;
const app = new URL(process.env.APP_ORIGIN ?? 'http://localhost:3000');
if (app.hostname !== 'localhost') throw new Error('Phone testing works only while APP_ORIGIN is on localhost.');
const isPrivate = (ip) => /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|127\.)/.test(ip);

// Prefer the usual Wi-Fi adapter. Pass an address to choose another: npm run phone -- 192.168.1.5
const found = Object.entries(networkInterfaces()).flatMap(([name, list]) =>
  list.filter(({ family, internal, address }) => family === 'IPv4' && !internal && isPrivate(address)).map(({ address }) => ({ name, address })));
const ip = process.argv[2] ?? (found.find(({ name }) => /wi-?fi|wlan/i.test(name)) ?? found[0])?.address;
if (!ip || !found.some(({ address }) => address === ip)) {
  throw new Error(`No usable Wi-Fi address. Found: ${found.map(({ name, address }) => `${name} ${address}`).join(', ') || 'none'}`);
}

const folder = fileURLToPath(new URL('../.local/phone/', import.meta.url));
const keyFile = `${folder}${ip}.key`, certFile = `${folder}${ip}.crt`;
mkdirSync(folder, { recursive: true });
const openssl = ['C:/Program Files/Git/usr/bin/openssl.exe'].find(existsSync) ?? 'openssl';
try {
  execFileSync(openssl, ['x509', '-checkend', '86400', '-noout', '-in', certFile], { stdio: 'ignore' });
} catch {
  execFileSync(openssl, ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '90', '-keyout', keyFile, '-out', certFile,
    '-subj', '/CN=Courtside phone test', '-addext', `subjectAltName=IP:${ip}`, '-addext', 'extendedKeyUsage=serverAuth'],
  { stdio: 'ignore', env: { ...process.env, MSYS_NO_PATHCONV: '1' } });
}

const own = `https://${ip}:${port}`;
function headersFor(request) {
  const headers = { ...request.headers, host: app.host, 'x-forwarded-for': request.socket.remoteAddress.replace('::ffff:', '') };
  // Only this address is treated as the app's own. Requests sent by any other site keep their origin and are refused.
  if (headers.origin === own) headers.origin = app.origin;
  if (headers.referer?.startsWith(own + '/')) headers.referer = app.origin + headers.referer.slice(own.length);
  return headers;
}
const target = (request) => ({ host: 'localhost', port: app.port || 80, method: request.method, path: request.url, headers: headersFor(request) });

const server = https.createServer({ key: readFileSync(keyFile), cert: readFileSync(certFile) }, (request, response) => {
  const forward = http.request(target(request), (reply) => {
    response.writeHead(reply.statusCode, reply.headers);
    reply.pipe(response);
  });
  forward.on('error', () => {
    if (response.headersSent) return response.destroy();
    response.writeHead(502, { 'Content-Type': 'text/plain' }).end('The app is not running. Start it with: npm run dev');
  });
  response.on('close', () => forward.destroy());
  request.pipe(forward);
});
server.on('upgrade', (request, socket, head) => {
  const forward = http.request(target(request));
  forward.on('upgrade', (reply, upstream, first) => {
    const lines = Object.entries(reply.headers).map(([name, value]) => `${name}: ${value}`);
    socket.write(`HTTP/1.1 101 Switching Protocols\r\n${lines.join('\r\n')}\r\n\r\n`);
    if (first.length) socket.write(first);
    if (head.length) upstream.write(head);
    upstream.on('error', () => socket.destroy()).on('close', () => socket.destroy());
    socket.on('close', () => upstream.destroy());
    upstream.pipe(socket).pipe(upstream);
  });
  forward.on('response', () => socket.destroy()).on('error', () => socket.destroy());
  socket.on('error', () => forward.destroy());
  forward.end();
});
server.on('error', (error) => { console.error(error.code === 'EADDRINUSE' ? 'Phone testing is already running.' : error.message); process.exit(1); });
server.listen(port, ip, async () => {
  console.log(await QRCode.toString(own, { type: 'terminal', small: true }));
  console.log(`Open on a phone using the same Wi-Fi: ${own}\nGate scanner: ${own}/scan\nPress Ctrl+C to stop.`);
});
