import { EditorView } from '@codemirror/view';

/** CodeMirror 6 深色夜間主題：所有色票與間距皆引用 tokens.css 變數。 */
export const nocturneEditorTheme = EditorView.theme(
  {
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
      paddingTop: 'var(--space-3)',
      paddingBottom: 'var(--space-1)',
    },
    '.cm-md-h2': {
      fontSize: 'var(--text-h2)',
      lineHeight: 'var(--leading-heading)',
      fontWeight: '600',
      color: 'var(--color-text-heading)',
      paddingTop: 'var(--space-3)',
      paddingBottom: 'var(--space-1)',
    },
    '.cm-md-h3': {
      fontSize: 'var(--text-h3)',
      lineHeight: 'var(--leading-heading)',
      fontWeight: '600',
      color: 'var(--color-text-heading)',
      paddingTop: 'var(--space-2)',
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
      fontSize: '0.9em',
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
      borderLeft: '2px solid var(--color-border-strong)',
      paddingLeft: 'var(--space-4)',
      color: 'var(--color-text-secondary)',
    },
    '.cm-bullet-widget': {
      display: 'inline-block',
      width: '1em',
      color: 'var(--color-text-secondary)',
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
      marginRight: 'var(--space-2)',
      cursor: 'pointer',
      position: 'relative',
    },
    '.cm-task-checkbox:checked': {
      borderColor: 'var(--color-accent)',
      backgroundColor: 'var(--color-accent)',
    },
    '.cm-hr-widget': {
      border: 'none',
      borderTop: '1px solid var(--color-border)',
      margin: 'var(--space-4) 0',
    },
    '.cm-md-codeblock': {
      fontFamily: 'var(--font-mono)',
      fontSize: 'var(--text-md)',
      backgroundColor: 'var(--color-bg-raised)',
      paddingLeft: 'var(--space-3)',
      paddingRight: 'var(--space-3)',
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
      margin: 'var(--space-4) 0',
      padding: '0',
    },
    '.cm-image-widget__img': {
      display: 'block',
      maxWidth: '100%',
      height: 'auto',
      borderRadius: 'var(--radius-md)',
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
  },
  { dark: true },
);
