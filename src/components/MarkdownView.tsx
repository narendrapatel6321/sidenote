import { useMemo } from 'react';
import { marked } from 'marked';
import DOMPurify from 'dompurify';

marked.setOptions({
  breaks: true,
  gfm: true,
});

interface MarkdownViewProps {
  content: string;
  className?: string;
}

export function MarkdownView({ content, className = '' }: MarkdownViewProps) {
  const html = useMemo(() => {
    const raw = marked.parse(content || '', { async: false });
    return DOMPurify.sanitize(typeof raw === 'string' ? raw : '');
  }, [content]);

  return (
    <div
      className={`markdown-prose ${className}`}
      dangerouslySetInnerHTML={{ __html: html }}
    />
  );
}
