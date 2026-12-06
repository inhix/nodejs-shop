/**
 * Runs tasks one at a time, in arrival order, inside this process. Waiting here costs no
 * database connection; waiting on a Postgres lock would hold one, and a burst of such waits
 * drains the pool (#72, #74). Queue writes that would otherwise all wait on the same locks,
 * then keep the database lock for correctness across instances.
 */
export class SerialQueue {
  private tail: Promise<unknown> = Promise.resolve();

  run<T>(task: () => Promise<T>): Promise<T> {
    const result = this.tail.then(task, task);
    // The next task waits for this one to settle, whether it succeeded or failed.
    this.tail = result.catch(() => undefined);
    return result;
  }
}
