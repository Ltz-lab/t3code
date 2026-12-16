// Fork-only: the small slice of Discord markdown the feed panel renders. Plain React nodes, no HTML.
import type { ReactNode } from "react";

import { cn } from "~/lib/utils";

export interface DiscordMarkupContext {
  readonly mentions: Readonly<Record<string, string>>;
  readonly channels: Readonly<Record<string, string>>;
  readonly selfId: string | null;
}

const INLINE =
  /<@!?(\d+)>|<@&(\d+)>|<#(\d+)>|<(a?):(\w+):(\d+)>|(https?:\/\/[^\s<>]+[^\s<>.,;:!?)\]'"])|`([^`\n]+)`|\*\*([^*\n]+)\*\*|__([^_\n]+)__|\*([^*\n]+)\*|(?<![\w])_([^_\n]+)_(?![\w])|~~([^~\n]+)~~|\|\|([^|\n]+)\|\|/g;

function renderInline(text: string, ctx: DiscordMarkupContext, keyBase: string): ReactNode[] {
  const out: ReactNode[] = [];
  let last = 0;
  let index = 0;
  for (const match of text.matchAll(INLINE)) {
    const start = match.index ?? 0;
    if (start > last) out.push(text.slice(last, start));
    const key = `${keyBase}-${index++}`;
    const [
      ,
      userId,
      roleId,
      channelId,
      animated,
      emojiName,
      emojiId,
      url,
      code,
      bold,
      underline,
      italicStar,
      italicUnderscore,
      strike,
      spoiler,
    ] = match;
    if (userId !== undefined) {
      const name = ctx.mentions[userId] ?? userId;
      out.push(
        <span
          key={key}
          className={cn(
            "rounded-sm px-0.5 font-medium",
            userId === ctx.selfId
              ? "bg-warning/24 text-warning-foreground"
              : "bg-info/16 text-info-foreground",
          )}
        >
          @{name}
        </span>,
      );
    } else if (roleId !== undefined) {
      out.push(
        <span key={key} className="rounded-sm bg-info/16 px-0.5 font-medium text-info-foreground">
          @role
        </span>,
      );
    } else if (channelId !== undefined) {
      out.push(
        <span key={key} className="rounded-sm bg-info/16 px-0.5 font-medium text-info-foreground">
          #{ctx.channels[channelId] ?? "channel"}
        </span>,
      );
    } else if (emojiId !== undefined) {
      out.push(
        <img
          key={key}
          alt={`:${emojiName}:`}
          src={`https://cdn.discordapp.com/emojis/${emojiId}.${animated ? "gif" : "webp"}?size=48`}
          className="inline-block size-5 align-text-bottom"
          loading="lazy"
        />,
      );
    } else if (url !== undefined) {
      out.push(
        <a
          key={key}
          href={url}
          target="_blank"
          rel="noreferrer noopener"
          className="break-all text-info-foreground underline-offset-2 hover:underline"
        >
          {url}
        </a>,
      );
    } else if (code !== undefined) {
      out.push(
        <code key={key} className="rounded bg-muted px-1 py-px font-mono text-xs">
          {code}
        </code>,
      );
    } else if (bold !== undefined) {
      out.push(
        <strong key={key} className="font-semibold">
          {renderInline(bold, ctx, key)}
        </strong>,
      );
    } else if (underline !== undefined) {
      out.push(
        <span key={key} className="underline">
          {renderInline(underline, ctx, key)}
        </span>,
      );
    } else if (italicStar !== undefined || italicUnderscore !== undefined) {
      out.push(<em key={key}>{renderInline(italicStar ?? italicUnderscore ?? "", ctx, key)}</em>);
    } else if (strike !== undefined) {
      out.push(
        <s key={key} className="opacity-70">
          {renderInline(strike, ctx, key)}
        </s>,
      );
    } else if (spoiler !== undefined) {
      out.push(<Spoiler key={key}>{renderInline(spoiler, ctx, key)}</Spoiler>);
    }
    last = start + match[0].length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

function Spoiler(props: { readonly children: ReactNode }) {
  return (
    <span
      tabIndex={0}
      className="cursor-pointer rounded-sm bg-foreground/80 px-0.5 text-transparent transition-colors focus:bg-muted focus:text-foreground"
    >
      {props.children}
    </span>
  );
}

/** Renders message text: fenced code, quotes, headers, `-#` subtext, and inline markup. */
export function DiscordMarkup(props: {
  readonly content: string;
  readonly ctx: DiscordMarkupContext;
}): ReactNode {
  const blocks: ReactNode[] = [];
  const parts = props.content.split(/```/);
  let offset = 0;
  let inCode = false;
  for (const part of parts) {
    const partStart = offset;
    offset += part.length + 3;
    const code = inCode;
    inCode = !inCode;
    if (code) {
      const newline = part.indexOf("\n");
      const firstLine = newline >= 0 ? part.slice(0, newline) : "";
      const body = /^[\w+-]{1,20}$/.test(firstLine) ? part.slice(newline + 1) : part;
      blocks.push(
        <pre
          key={`code-${partStart}`}
          className="my-1 overflow-x-auto rounded-md border border-border bg-muted/60 p-2 font-mono text-xs whitespace-pre"
        >
          {body.replace(/\n$/, "")}
        </pre>,
      );
      continue;
    }
    const lines = part.split("\n");
    let lineStart = partStart;
    for (const [lineNumber, line] of lines.entries()) {
      const key = `l-${lineStart}`;
      lineStart += line.length + 1;
      if (line.length === 0) {
        if (lineNumber > 0 && lineNumber < lines.length - 1) {
          blocks.push(<div key={key} className="h-2" />);
        }
        continue;
      }
      const subtext = /^-# (.*)$/.exec(line);
      if (subtext) {
        blocks.push(
          <div key={key} className="text-2xs text-muted-foreground">
            {renderInline(subtext[1] ?? "", props.ctx, key)}
          </div>,
        );
        continue;
      }
      const header = /^(#{1,3}) (.*)$/.exec(line);
      if (header) {
        const level = header[1]?.length ?? 1;
        blocks.push(
          <div
            key={key}
            className={cn(
              "font-semibold",
              level === 1 ? "text-base" : level === 2 ? "text-sm" : "",
            )}
          >
            {renderInline(header[2] ?? "", props.ctx, key)}
          </div>,
        );
        continue;
      }
      const quote = /^> ?(.*)$/.exec(line);
      if (quote) {
        blocks.push(
          <div key={key} className="border-l-2 border-border pl-2 text-muted-foreground">
            {renderInline(quote[1] ?? "", props.ctx, key)}
          </div>,
        );
        continue;
      }
      blocks.push(
        <div key={key} className="whitespace-pre-wrap break-words">
          {renderInline(line, props.ctx, key)}
        </div>,
      );
    }
  }
  return blocks;
}
