/**
 * Runs tasks one at a time, in arrival order, inside this process. Waiting here costs no
 * database connection; waiting on a Postgres lock would hold one (#72).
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
