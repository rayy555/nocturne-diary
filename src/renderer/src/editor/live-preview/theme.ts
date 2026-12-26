import { EditorView } from '@codemirror/view';

/**
 * 所有色票與間距皆引用 tokens.css 變數，換主題、字體或字級都不必重建編輯器，
 * 因此這裡不區分深淺色。
 */
export const nocturneEditorTheme = EditorView.theme({
  '&': {
    backgroundColor: 'transparent',
    color: 'var(--color-text)',
    fontFamily: 'var(--font-body)',
    fontSize: 'var(--text-body)',
    lineHeight: 'var(--leading-body)',
  },
  '&.cm-focused': {
    outline: 'none',
  },
  '.cm-scroller': {
    fontFamily: 'var(--font-body)',
    lineHeight: 'var(--leading-body)',
    letterSpacing: 'var(--tracking-body)',
    overflow: 'visible',
  },
  '.cm-content': {
    padding: '0 0 40vh 0',
    caretColor: 'var(--color-accent)',
  },
  '.cm-line': {
    padding: '0',
  },
  '.cm-cursor, .cm-dropCursor': {
    borderLeftColor: 'var(--color-accent)',
    borderLeftWidth: '2px',
  },
  '&.cm-focused .cm-selectionBackground, .cm-selectionBackground, .cm-content ::selection': {
    backgroundColor: 'var(--color-selection)',
  },
  '.cm-placeholder': {
    color: 'var(--color-text-muted)',
  },

  // 標題
  '.cm-md-h1': {
    fontSize: 'var(--text-h1)',
    lineHeight: 'var(--leading-heading)',
    fontWeight: '600',
    color: 'var(--color-text-heading)',
    paddingTop: 'var(--space-5)',
    paddingBottom: 'var(--space-2)',
  },
  '.cm-md-h2': {
    fontSize: 'var(--text-h2)',
    lineHeight: 'var(--leading-heading)',
    fontWeight: '600',
    color: 'var(--color-text-heading)',
    paddingTop: 'var(--space-4)',
    paddingBottom: 'var(--space-1)',
  },
  '.cm-md-h3': {
    fontSize: 'var(--text-h3)',
    lineHeight: 'var(--leading-heading)',
    fontWeight: '600',
    color: 'var(--color-text-heading)',
    paddingTop: 'var(--space-3)',
  },
  '.cm-md-h4, .cm-md-h5, .cm-md-h6': {
    fontSize: 'var(--text-body)',
    lineHeight: 'var(--leading-heading)',
    fontWeight: '600',
    color: 'var(--color-text-heading)',
  },

  // 行內語法（中文不使用斜體，以 --color-text-heading 加虛線底線表示強調）
  '.cm-md-strong': {
    fontWeight: '600',
    color: 'var(--color-text-heading)',
  },
  '.cm-md-emphasis': {
    fontStyle: 'normal',
    color: 'var(--color-text-heading)',
    textDecoration: 'underline dashed var(--color-border-strong)',
    textUnderlineOffset: '4px',
  },
  '.cm-md-strike': {
    textDecoration: 'line-through',
    color: 'var(--color-text-secondary)',
  },
  '.cm-md-inline-code': {
    fontFamily: 'var(--font-mono)',
    fontSize: '0.88em',
    letterSpacing: '0',
    backgroundColor: 'var(--color-bg-raised)',
    borderRadius: 'var(--radius-sm)',
    padding: '1px 5px',
  },
  '.cm-md-link': {
    color: 'var(--color-accent)',
    textDecoration: 'underline',
    textUnderlineOffset: '3px',
    cursor: 'pointer',
  },

  // 引用、清單、核取方塊、分隔線、程式碼區塊
  '.cm-md-quote': {
    borderLeft: '3px solid var(--color-accent)',
    paddingLeft: 'var(--space-4)',
    color: 'var(--color-text-secondary)',
  },
  '.cm-bullet-widget': {
    display: 'inline-block',
    width: '1.1em',
    color: 'var(--color-accent)',
  },
  '.cm-md-ordered-mark': {
    color: 'var(--color-text-secondary)',
  },
  '.cm-task-checkbox': {
    appearance: 'none',
    width: '15px',
    height: '15px',
    borderRadius: 'var(--radius-sm)',
    border: '1.5px solid var(--color-border-strong)',
    backgroundColor: 'transparent',
    verticalAlign: '-2px',
    margin: '0 var(--space-2) 0 0',
    cursor: 'pointer',
    position: 'relative',
  },
  '.cm-task-checkbox:checked': {
    borderColor: 'var(--color-accent)',
    backgroundColor: 'var(--color-accent)',
  },
  '.cm-task-checkbox:checked::before': {
    content: '""',
    position: 'absolute',
    left: '3.5px',
    top: '0.5px',
    width: '3px',
    height: '7px',
    border: 'solid var(--color-on-accent)',
    borderWidth: '0 2px 2px 0',
    transform: 'rotate(45deg)',
  },
  '.cm-hr-widget': {
    border: 'none',
    borderTop: '1px solid var(--color-border-strong)',
    width: '30%',
    margin: 'var(--space-5) auto',
    opacity: '0.6',
  },
  '.cm-md-codeblock': {
    fontFamily: 'var(--font-mono)',
    fontSize: '0.86em',
    lineHeight: '1.75',
    letterSpacing: '0',
    backgroundColor: 'var(--color-bg-raised)',
    paddingLeft: 'var(--space-4)',
    paddingRight: 'var(--space-4)',
  },
  '.cm-md-codeblock-start': {
    paddingTop: 'var(--space-3)',
    borderTopLeftRadius: 'var(--radius-md)',
    borderTopRightRadius: 'var(--radius-md)',
  },
  '.cm-md-codeblock-end': {
    paddingBottom: 'var(--space-3)',
    borderBottomLeftRadius: 'var(--radius-md)',
    borderBottomRightRadius: 'var(--radius-md)',
  },
  '.cm-md-fence-hidden': {
    fontSize: '0',
    lineHeight: '0',
    height: '4px',
    overflow: 'hidden',
    color: 'transparent',
  },

  // 圖片與佔位
  '.cm-image-widget': {
    margin: 'var(--space-5) 0',
    padding: '0',
  },
  '.cm-image-widget__img': {
    display: 'block',
    maxWidth: '100%',
    // 直式照片不超過一個畫面高，維持原比例並置中
    maxHeight: '72vh',
    width: 'auto',
    height: 'auto',
    margin: '0 auto',
    borderRadius: 'var(--radius-lg)',
    boxShadow: 'var(--shadow-image)',
  },
  '.cm-image-widget__error': {
    marginTop: 'var(--space-2)',
    color: 'var(--color-danger)',
    fontSize: 'var(--text-sm)',
  },
  '.cm-image-placeholder': {
    margin: 'var(--space-4) 0',
    padding: 'var(--space-4)',
    borderRadius: 'var(--radius-md)',
    backgroundColor: 'var(--color-bg-raised)',
    color: 'var(--color-text-secondary)',
    fontSize: 'var(--text-sm)',
  },
});
