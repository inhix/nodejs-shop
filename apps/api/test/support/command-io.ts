import type { CommandIo } from '../../src/users/command-line.js';

/** A terminal with scripted answers, recording what the command printed. */
export function fakeIo(options: { interactive: boolean; answers?: string[]; stdin?: string }) {
  const answers = [...(options.answers ?? [])];
  const out: string[] = [];
  const errors: string[] = [];
  const prompts: { question: string; hidden: boolean }[] = [];
  const io: CommandIo = {
    interactive: options.interactive,
    prompt: (question, { hidden }) => {
      prompts.push({ question, hidden });
      return Promise.resolve(answers.shift() ?? '');
    },
    readStdin: () => Promise.resolve(options.stdin ?? ''),
    out: (line) => out.push(line),
    error: (line) => errors.push(line),
  };
  return { io, out, errors, prompts };
}
