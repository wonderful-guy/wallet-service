// A small, dependency free OpenAPI viewer served at /docs. It reads
// /openapi.json, lists operations by tag, renders schemas with $ref
// resolved, and has a "Try it" panel that sends real requests.
export const DOCS_PAGE = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>wallet-service API</title>
<style>
  :root { --fg:#1d2433; --muted:#5b6475; --line:#e3e6ec; --bg:#f7f8fa; --accent:#1f5eff; }
  * { box-sizing: border-box; }
  body { margin:0; font:15px/1.5 system-ui, -apple-system, Segoe UI, Roboto, sans-serif; color:var(--fg); background:var(--bg); }
  header { background:#fff; border-bottom:1px solid var(--line); padding:20px 24px; }
  header h1 { margin:0 0 4px; font-size:22px; }
  header p { margin:0; color:var(--muted); max-width:820px; }
  main { max-width:980px; margin:0 auto; padding:16px 24px 60px; }
  h2 { font-size:17px; margin:28px 0 8px; text-transform:capitalize; }
  details.op { background:#fff; border:1px solid var(--line); border-radius:8px; margin:8px 0; }
  details.op > summary { cursor:pointer; padding:10px 14px; display:flex; gap:12px; align-items:center; list-style:none; }
  details.op > summary::-webkit-details-marker { display:none; }
  .m { font:600 12px/1 ui-monospace, Menlo, monospace; padding:5px 8px; border-radius:4px; color:#fff; min-width:58px; text-align:center; }
  .GET { background:#2f7d4f; } .POST { background:#1f5eff; } .PUT { background:#9a5b00; } .DELETE { background:#b42318; }
  .path { font-family:ui-monospace, Menlo, monospace; font-size:14px; }
  .sum { color:var(--muted); margin-left:auto; text-align:right; }
  .body { padding:4px 16px 16px; border-top:1px solid var(--line); }
  table { border-collapse:collapse; width:100%; font-size:14px; margin:6px 0 12px; }
  th, td { text-align:left; padding:6px 8px; border-bottom:1px solid var(--line); vertical-align:top; }
  th { color:var(--muted); font-weight:600; }
  pre { background:#f1f3f7; border-radius:6px; padding:10px; overflow:auto; font-size:13px; margin:6px 0; }
  code { font-family:ui-monospace, Menlo, monospace; font-size:13px; }
  h4 { margin:14px 0 4px; font-size:14px; }
  label { display:block; font-size:13px; color:var(--muted); margin-top:8px; }
  input, textarea { width:100%; font:13px ui-monospace, Menlo, monospace; padding:6px 8px; border:1px solid var(--line); border-radius:6px; }
  textarea { min-height:90px; }
  button { margin-top:10px; background:var(--accent); color:#fff; border:0; border-radius:6px; padding:8px 14px; font-weight:600; cursor:pointer; }
  .status { font-weight:600; }
  .err { color:#b42318; }
</style>
</head>
<body>
<header><h1 id="title">API</h1><p id="desc"></p></header>
<main id="main"><p>Loading /openapi.json ...</p></main>
<script>
(function () {
  var spec;
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[c]; }); }
  function deref(node) {
    if (node && node.$ref) {
      var parts = node.$ref.replace(/^#\\//, '').split('/');
      var cur = spec;
      parts.forEach(function (p) { cur = cur && cur[p]; });
      return cur || {};
    }
    return node || {};
  }
  function schemaToExample(schema, depth) {
    schema = deref(schema);
    if (depth > 6) return null;
    if (schema.example !== undefined) return schema.example;
    if (schema.allOf) return schema.allOf.reduce(function (acc, s) { return Object.assign(acc, schemaToExample(s, depth + 1)); }, {});
    if (schema.oneOf) return schemaToExample(schema.oneOf[0], depth + 1);
    var type = Array.isArray(schema.type) ? schema.type[0] : schema.type;
    if (schema.enum) return schema.enum[0];
    if (type === 'object' || schema.properties) {
      var out = {};
      Object.keys(schema.properties || {}).forEach(function (k) { out[k] = schemaToExample(schema.properties[k], depth + 1); });
      return out;
    }
    if (type === 'array') return [schemaToExample(schema.items, depth + 1)];
    if (type === 'integer' || type === 'number') return 0;
    if (type === 'boolean') return true;
    if (schema.format === 'uuid') return '00000000-0000-0000-0000-000000000000';
    if (schema.format === 'date-time') return new Date(0).toISOString();
    return 'string';
  }
  function schemaTable(schema) {
    schema = deref(schema);
    if (!schema.properties) return '<pre>' + esc(JSON.stringify(schemaToExample(schema, 0), null, 2)) + '</pre>';
    var req = schema.required || [];
    var rows = Object.keys(schema.properties).map(function (k) {
      var p = deref(schema.properties[k]);
      var type = (Array.isArray(p.type) ? p.type.join(' | ') : p.type) || (p.enum ? 'enum' : 'object');
      if (p.enum) type += ' (' + p.enum.join(', ') + ')';
      return '<tr><td><code>' + esc(k) + '</code>' + (req.indexOf(k) >= 0 ? ' *' : '') + '</td><td>' + esc(type) + '</td><td>' + esc(p.description || '') + '</td></tr>';
    }).join('');
    return '<table><tr><th>Field</th><th>Type</th><th>Notes</th></tr>' + rows + '</table>';
  }
  function uuid() {
    if (window.crypto && crypto.randomUUID) return crypto.randomUUID();
    return 'key-' + Date.now() + '-' + Math.random().toString(16).slice(2);
  }
  function renderOp(method, path, op, idx) {
    var params = (op.parameters || []).map(deref);
    var html = '<details class="op"><summary><span class="m ' + method + '">' + method + '</span><span class="path">' + esc(path) + '</span><span class="sum">' + esc(op.summary || '') + '</span></summary><div class="body">';
    if (op.description) html += '<p>' + esc(op.description) + '</p>';
    if (params.length) {
      html += '<h4>Parameters</h4><table><tr><th>Name</th><th>In</th><th>Notes</th></tr>' + params.map(function (p) {
        return '<tr><td><code>' + esc(p.name) + '</code>' + (p.required ? ' *' : '') + '</td><td>' + esc(p.in) + '</td><td>' + esc(p.description || '') + '</td></tr>';
      }).join('') + '</table>';
    }
    var reqBody = op.requestBody && deref(op.requestBody);
    var bodySchema = reqBody && reqBody.content && reqBody.content['application/json'] && reqBody.content['application/json'].schema;
    if (bodySchema) html += '<h4>Request body</h4>' + schemaTable(bodySchema);
    html += '<h4>Responses</h4><table><tr><th>Status</th><th>Meaning</th></tr>' + Object.keys(op.responses || {}).map(function (code) {
      var r = deref(op.responses[code]);
      return '<tr><td><code>' + esc(code) + '</code></td><td>' + esc(r.description || '') + '</td></tr>';
    }).join('') + '</table>';
    var pathParams = params.filter(function (p) { return p.in === 'path'; });
    var needsUser = (op.security || spec.security || []).some(function (s) { return s.demoUser; });
    html += '<h4>Try it</h4><form data-idx="' + idx + '">';
    pathParams.forEach(function (p) { html += '<label>' + esc(p.name) + '<input name="path:' + esc(p.name) + '" required></label>'; });
    if (method === 'GET') params.filter(function (p) { return p.in === 'query'; }).forEach(function (p) { html += '<label>' + esc(p.name) + ' (query)<input name="query:' + esc(p.name) + '"></label>'; });
    if (needsUser) html += '<label>X-User-Id<input name="user" class="user-id"></label>';
    if (method === 'POST') html += '<label>Idempotency-Key<input name="key" value="' + uuid() + '"></label>';
    if (bodySchema) html += '<label>Body<textarea name="body">' + esc(JSON.stringify(schemaToExample(bodySchema, 0), null, 2)) + '</textarea></label>';
    html += '<button type="submit">Send</button><div class="out"></div></form></div></details>';
    return html;
  }
  function render() {
    document.getElementById('title').textContent = spec.info.title + ' ' + spec.info.version;
    document.getElementById('desc').textContent = spec.info.description || '';
    var groups = {}; var ops = [];
    Object.keys(spec.paths).forEach(function (path) {
      ['get', 'post', 'put', 'delete'].forEach(function (m) {
        var op = spec.paths[path][m];
        if (!op) return;
        var tag = (op.tags && op.tags[0]) || 'other';
        (groups[tag] = groups[tag] || []).push(ops.length);
        ops.push({ method: m.toUpperCase(), path: path, op: op });
      });
    });
    var order = (spec.tags || []).map(function (t) { return t.name; });
    Object.keys(groups).forEach(function (t) { if (order.indexOf(t) < 0) order.push(t); });
    var html = '<p>Demo users: <code>GET /v1/users</code>, then send a user id as <code>X-User-Id</code>. Every POST needs an <code>Idempotency-Key</code>.</p>';
    order.filter(function (t) { return groups[t]; }).forEach(function (t) {
      html += '<h2>' + esc(t) + '</h2>' + groups[t].map(function (i) { return renderOp(ops[i].method, ops[i].path, ops[i].op, i); }).join('');
    });
    var main = document.getElementById('main');
    main.innerHTML = html;
    var saved = localStorage.getItem('docs.userId') || '';
    main.querySelectorAll('.user-id').forEach(function (el) { el.value = saved; });
    main.addEventListener('submit', function (ev) {
      ev.preventDefault();
      var form = ev.target; var o = ops[Number(form.getAttribute('data-idx'))];
      var url = o.path; var qs = new URLSearchParams(); var headers = { 'content-type': 'application/json' }; var body;
      new FormData(form).forEach(function (val, name) {
        if (name.indexOf('path:') === 0) url = url.replace('{' + name.slice(5) + '}', encodeURIComponent(String(val)));
        else if (name.indexOf('query:') === 0) { if (val) qs.set(name.slice(6), String(val)); }
        else if (name === 'user') { if (val) { headers['x-user-id'] = String(val); localStorage.setItem('docs.userId', String(val)); } }
        else if (name === 'key') headers['idempotency-key'] = String(val);
        else if (name === 'body') body = String(val);
      });
      var out = form.querySelector('.out');
      out.innerHTML = '<p>Sending ...</p>';
      fetch(url + (qs.toString() ? '?' + qs : ''), { method: o.method, headers: headers, body: o.method === 'GET' ? undefined : body })
        .then(function (res) {
          return res.text().then(function (text) {
            var pretty = text; try { pretty = JSON.stringify(JSON.parse(text), null, 2); } catch (e) {}
            var replay = res.headers.get('idempotent-replayed') ? ' (replayed)' : '';
            out.innerHTML = '<p class="status">HTTP ' + res.status + replay + '</p><pre>' + esc(pretty) + '</pre>';
          });
        })
        .catch(function (err) { out.innerHTML = '<p class="err">' + esc(err.message) + '</p>'; });
    });
  }
  fetch('/openapi.json').then(function (r) { return r.json(); }).then(function (s) { spec = s; render(); })
    .catch(function (err) { document.getElementById('main').innerHTML = '<p class="err">Could not load /openapi.json: ' + esc(err.message) + '</p>'; });
})();
</script>
</body>
</html>
`;
