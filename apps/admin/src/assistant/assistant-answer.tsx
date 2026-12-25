import Link from 'next/link';

import { answerBlocks } from './answer-blocks';
import type { Inline } from './answer-blocks';

interface AssistantAnswerProps {
  answer: string;
  pages: readonly string[];
  /** After a link is pressed. */
  onFollow: () => void;
}

/** The helper's answer, laid out. */
export function AssistantAnswer({ answer, pages, onFollow }: AssistantAnswerProps) {
  return (
    <div className="flex flex-col gap-2">
      {answerBlocks(answer, pages).map((block, index) => {
        if (block.type === 'paragraph') {
          return (
            <p key={index}>
              <Pieces content={block.content} onFollow={onFollow} />
            </p>
          );
        }
        const List = block.type === 'steps' ? 'ol' : 'ul';
        return (
          <List
            key={index}
            className={`flex flex-col gap-1.5 pl-5 ${block.type === 'steps' ? 'list-decimal' : 'list-disc'}`}
          >
            {block.items.map((item, position) => (
              <li key={position}>
                <Pieces content={item} onFollow={onFollow} />
              </li>
            ))}
          </List>
        );
      })}
    </div>
  );
}

function Pieces({ content, onFollow }: { content: readonly Inline[]; onFollow: () => void }) {
  return content.map(({ text, href }, index) =>
    href === undefined ? (
      text
    ) : (
      <Link key={index} href={href} onClick={onFollow} className="underline underline-offset-4">
        {text}
      </Link>
    ),
  );
}
