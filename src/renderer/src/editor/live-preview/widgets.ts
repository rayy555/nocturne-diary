import { WidgetType, type EditorView } from '@codemirror/view';

/** 可點擊核取方塊：點擊時動態以 view.posAtDOM 定位，只修改 [ ] ↔ [x] 單一字元。 */
export class CheckboxWidget extends WidgetType {
  constructor(readonly checked: boolean) {
    super();
  }

  override eq(other: CheckboxWidget): boolean {
    return this.checked === other.checked;
  }

  toDOM(view: EditorView): HTMLElement {
    const input = document.createElement('input');
    input.type = 'checkbox';
    input.checked = this.checked;
    input.className = 'cm-task-checkbox';
    input.setAttribute('aria-label', this.checked ? '已完成項目' : '未完成項目');
    input.addEventListener('mousedown', (e) => {
      e.preventDefault();
    });
    input.addEventListener('change', () => {
      // 動態計算目前位置並驗證該處確為 [ ] / [x] / [X]，避免組字或編輯後改錯字元（A6）
      const pos = view.posAtDOM(input);
      const marker = view.state.doc.sliceString(pos, pos + 3);
      if (marker !== '[ ]' && marker !== '[x]' && marker !== '[X]') {
        return;
      }
      const nextChar = marker === '[ ]' ? 'x' : ' ';
      view.dispatch({
        changes: { from: pos + 1, to: pos + 2, insert: nextChar },
      });
    });
    return input;
  }

  override ignoreEvent(): boolean {
    return true;
  }
}

export class BulletWidget extends WidgetType {
  override eq(): boolean {
    return true;
  }

  toDOM(): HTMLElement {
    const span = document.createElement('span');
    span.className = 'cm-bullet-widget';
    span.setAttribute('aria-hidden', 'true');
    span.textContent = '•';
    return span;
  }
}

export class HorizontalRuleWidget extends WidgetType {
  override eq(): boolean {
    return true;
  }

  toDOM(): HTMLElement {
    const hr = document.createElement('hr');
    hr.className = 'cm-hr-widget';
    return hr;
  }
}

/**
 * 區塊圖片 widget：僅接受 nocturne-asset://image/<uuid>，絕不使用 blob: 或 Base64。
 * 圖片載入後呼叫 view.requestMeasure() 更新垂直高度。
 */
export class ImageWidget extends WidgetType {
  constructor(
    readonly url: string,
    readonly alt: string,
  ) {
    super();
  }

  override eq(other: ImageWidget): boolean {
    return this.url === other.url && this.alt === other.alt;
  }

  toDOM(view: EditorView): HTMLElement {
    const figure = document.createElement('figure');
    figure.className = 'cm-image-widget';

    const img = document.createElement('img');
    img.className = 'cm-image-widget__img';
    img.src = this.url;
    img.alt = this.alt;
    img.draggable = false;

    const remeasure = () => view.requestMeasure();
    img.addEventListener('load', remeasure);
    img.addEventListener('error', () => {
      figure.classList.add('cm-image-widget--error');
      const caption = document.createElement('figcaption');
      caption.className = 'cm-image-widget__error';
      caption.textContent = '無法載入圖片';
      figure.appendChild(caption);
      remeasure();
    });

    figure.appendChild(img);
    return figure;
  }

  override ignoreEvent(): boolean {
    return true;
  }
}

export class ImagePlaceholderWidget extends WidgetType {
  constructor(readonly placeholderId: string) {
    super();
  }

  override eq(other: ImagePlaceholderWidget): boolean {
    return this.placeholderId === other.placeholderId;
  }

  toDOM(): HTMLElement {
    const div = document.createElement('div');
    div.className = 'cm-image-placeholder';
    div.setAttribute('role', 'status');
    div.textContent = '正在處理圖片…';
    return div;
  }

  override ignoreEvent(): boolean {
    return true;
  }
}
