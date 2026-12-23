import { useEffect } from "react";

interface Title {
  text: string;
  over: boolean;
}

const titles: Title[] = [];

function write(): void {
  const title = titles.findLast(({ over }) => over) ?? titles[titles.length - 1];
  if (title) document.title = `${title.text} · Ruru`;
}

export function useTitle(text: string, over = false): void {
  useEffect(() => {
    const title = { text, over };
    titles.push(title);
    write();
    return () => {
      titles.splice(titles.indexOf(title), 1);
      write();
    };
  }, [text, over]);
}
