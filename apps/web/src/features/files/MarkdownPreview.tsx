import { EditorContent, useEditor } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import { Markdown } from '@tiptap/markdown';
import { TaskList, TaskItem } from '@tiptap/extension-list';
import { TableKit } from '@tiptap/extension-table';
import Image from '@tiptap/extension-image';

/** Read-only rendering uses the same Markdown schema as the file editor, without injecting source HTML. */
export default function MarkdownPreview({ content }: { content: string }) {
  const editor = useEditor({
    extensions: [StarterKit.configure({ underline: false, link: { openOnClick: true, protocols: ['http', 'https', 'mailto'] } }), TaskList, TaskItem, TableKit, Image.configure({ allowBase64: false, HTMLAttributes: { loading: 'lazy', referrerpolicy: 'no-referrer' } }), Markdown],
    content, contentType: 'markdown', editable: false,
    editorProps: { attributes: { class: 'werft-doc min-w-0 p-4 break-words outline-none' } },
  }, [content]);
  return <div className="min-w-0 overflow-x-auto rounded-xl bg-zinc-50 text-zinc-900 dark:bg-zinc-900 dark:text-zinc-100" data-markdown-preview=""><EditorContent editor={editor} /></div>;
}
