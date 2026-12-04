export type Method = 'GET' | 'POST' | 'PUT' | 'DELETE';

interface Route<H> {
  method: Method;
  path: string;
  pattern: RegExp;
  keys: string[];
  handler: H;
}

export type Match<H> =
  | { kind: 'found'; handler: H; params: Record<string, string> }
  | { kind: 'method_not_allowed'; allowed: Method[] }
  | { kind: 'not_found' };

/** A tiny path router: "/v1/holds/:id/capture" style patterns, no wildcards. */
export class Router<H> {
  private routes: Route<H>[] = [];

  add(method: Method, path: string, handler: H): this {
    const keys: string[] = [];
    const source = path
      .split('/')
      .map((part) => {
        if (part.startsWith(':')) {
          keys.push(part.slice(1));
          return '([^/]+)';
        }
        return part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      })
      .join('/');
    this.routes.push({ method, path, pattern: new RegExp(`^${source}/?$`), keys, handler });
    return this;
  }

  match(method: string, path: string): Match<H> {
    const allowed: Method[] = [];
    for (const route of this.routes) {
      const m = route.pattern.exec(path);
      if (!m) continue;
      if (route.method !== method) {
        allowed.push(route.method);
        continue;
      }
      const params: Record<string, string> = {};
      route.keys.forEach((k, i) => (params[k] = decodeURIComponent(m[i + 1]!)));
      return { kind: 'found', handler: route.handler, params };
    }
    return allowed.length ? { kind: 'method_not_allowed', allowed } : { kind: 'not_found' };
  }

  list(): { method: Method; path: string }[] {
    return this.routes.map((r) => ({ method: r.method, path: r.path }));
  }
}
