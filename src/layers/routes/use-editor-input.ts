import { useEffect, useLayoutEffect, useRef, useState, type Dispatch, type SetStateAction, type RefObject } from 'react';
import type { RouteDraft, RoutePlan } from '@zlayer/domain';
import { appendRouteText, insertRouteTextBefore, removeRouteEntry, replaceRouteText } from './draft';
import { updateRouteEntry } from './entry';

function entryElement(editor: HTMLDivElement | null, entryId: string) {
  return [...editor?.querySelectorAll<HTMLElement>('[data-route-entry]') ?? []]
    .find(element => element.dataset.routeEntry === entryId);
}

/** Text edits and their focus/scroll target stay attached to an entry ID. */
export function useEditorInput(plan: RoutePlan, update: Dispatch<SetStateAction<RouteDraft>>,
  inputRef: RefObject<HTMLInputElement | null>, editorRef: RefObject<HTMLDivElement | null>, expanded: boolean, closeMenu: () => void) {
  const [entry, setEntry] = useState('');
  const [inlineEdit, setInlineEdit] = useState<{ entryId: string; mode: 'insert' | 'replace'; originalText: string }>();
  const scrollTargetRef = useRef<string | undefined>(undefined);
  const previousEntryCountRef = useRef<number | undefined>(undefined);

  useLayoutEffect(() => {
    const editor = editorRef.current;
    if (!editor) return;
    if (!expanded) {
      editor.scrollLeft = editor.scrollWidth;
      return;
    }
    // The visual viewport can shrink after focus when a soft keyboard appears.
    const resize = new ResizeObserver(() => {
      const input = inputRef.current;
      if (input && document.activeElement === input) input.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    });
    resize.observe(editor);
    return () => resize.disconnect();
  }, [expanded]);

  useEffect(() => {
    const editor = editorRef.current;
    if (!editor) return;
    const target = scrollTargetRef.current;
    scrollTargetRef.current = undefined;
    const countChanged = previousEntryCountRef.current !== plan.entries.length;
    previousEntryCountRef.current = plan.entries.length;
    if (target === undefined) {
      if (countChanged) {
        if (expanded) editor.scrollTop = editor.scrollHeight;
        else editor.scrollLeft = editor.scrollWidth;
      }
      return;
    }
    entryElement(editor, target)?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [plan.entries, inlineEdit]);

  useEffect(() => {
    if (!inlineEdit) return;
    inputRef.current?.focus();
    if (inlineEdit.mode === 'replace') inputRef.current?.select();
    inputRef.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [inlineEdit]);

  const resetInput = () => { setEntry(''); setInlineEdit(undefined); };
  const validTarget = !inlineEdit || plan.entries.some(item => item.id === inlineEdit.entryId &&
    (inlineEdit.mode === 'insert' || item.text === inlineEdit.originalText));
  useEffect(() => { if (!validTarget) resetInput(); }, [validTarget]);

  const commitEntry = (value = entry) => {
    if (validTarget && value.trim()) {
      if (inlineEdit) {
        scrollTargetRef.current = inlineEdit.entryId;
        const edit = inlineEdit.mode === 'replace' ? replaceRouteText : insertRouteTextBefore;
        update(draft => edit(draft, inlineEdit.entryId, value));
      } else {
        scrollTargetRef.current = undefined;
        update(current => appendRouteText(current, value));
      }
    }
    resetInput();
  };
  const changeEntry = (value: string) => {
    const next = updateRouteEntry(value);
    if (next.commit !== undefined) commitEntry(next.commit);
    else setEntry(next.value);
  };
  const removeToken = (entryId: string) => {
    update(current => removeRouteEntry(current, entryId));
    closeMenu();
    setInlineEdit(undefined);
    inputRef.current?.focus();
  };
  const editInline = (entryId: string, mode: 'insert' | 'replace') => {
    const current = plan.entries.find(entry => entry.id === entryId);
    if (!current) return;
    setEntry(mode === 'replace' ? current.text : '');
    closeMenu();
    setInlineEdit({ entryId, mode, originalText: current.text });
  };
  const focusToken = (entryId: string) => {
    const token = entryElement(editorRef.current, entryId)?.querySelector<HTMLButtonElement>('.route-token');
    token?.focus();
    return !!token;
  };
  return { entry, inlineEdit, resetInput, changeEntry, commitEntry, editInline, removeToken, focusToken, scrollTargetRef };
}
