// Dev static server for the browser port. Any other static server works too.
//   node web/serve.js   ->  http://localhost:8099   (honors PORT and HOST)
const http = require('http'), fs = require('fs'), path = require('path');
const root = __dirname;
const types = { '.html':'text/html', '.js':'text/javascript', '.json':'application/json',
  '.png':'image/png', '.svg':'image/svg+xml', '.jpg':'image/jpeg', '.jpeg':'image/jpeg',
  '.wav':'audio/wav', '.webm':'video/webm' };

http.createServer((req, res) => {
  let p = decodeURIComponent(req.url.split('?')[0].split('#')[0]);
  if (p === '/favicon.ico') { res.writeHead(204); res.end(); return; }   // no icon: silence the 404
  if (p === '/') p = '/index.html';
  const f = path.join(root, p);
  fs.readFile(f, (e, d) => {
    if (e) { res.writeHead(404); res.end('404'); }
    else { res.writeHead(200, { 'Content-Type': types[path.extname(f)] || 'application/octet-stream' }); res.end(d); }
  });
}).listen(process.env.PORT || 8099, process.env.HOST || undefined, function () {
  const a = this.address();
  console.log('serving on ' + (a.address === '::' ? '' : a.address + ':') + a.port);
});
