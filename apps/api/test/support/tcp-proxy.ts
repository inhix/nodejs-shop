import { connect, createServer } from 'node:net';
import type { AddressInfo, Server, Socket } from 'node:net';

export interface CuttableProxy {
  /** Starts listening on a free local port and returns it. */
  listen(): Promise<number>;
  /** Destroys every open connection at once, as a failover or a dropped network path does. */
  cutAll(): void;
  /** Cuts every connection and refuses new ones until `accept()`: the server is down. */
  refuse(): void;
  /** Accepts connections again: the server is back. */
  accept(): void;
  /** How many connections it has accepted so far. */
  accepted(): number;
  close(): Promise<void>;
}

/**
 * A TCP proxy in front of a real server (Redis in these tests) that can cut every open
 * connection at once, and refuse new ones for a while, without changing its port. `target` is read
 * on every connection, so a test can point it at the new port a container gets when it restarts.
 */
export function cuttableProxy(target: { host: string; port: number }): CuttableProxy {
  const open = new Set<Socket>();
  let accepted = 0;
  let refusing = false;
  const server: Server = createServer((client) => {
    if (refusing) {
      client.destroy();
      return;
    }
    accepted += 1;
    const upstream = connect(target.port, target.host);
    for (const socket of [client, upstream]) {
      open.add(socket);
      socket.on('close', () => open.delete(socket));
      socket.on('error', () => undefined);
    }
    client.pipe(upstream).pipe(client);
  });
  const cutAll = (): void => {
    for (const socket of open) socket.destroy();
  };
  return {
    async listen() {
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
      return (server.address() as AddressInfo).port;
    },
    cutAll,
    refuse() {
      refusing = true;
      cutAll();
    },
    accept() {
      refusing = false;
    },
    accepted: () => accepted,
    close: () =>
      new Promise((resolve) => {
        cutAll();
        server.close(() => {
          resolve();
        });
      }),
  };
}
