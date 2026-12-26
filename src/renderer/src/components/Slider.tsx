import { useId } from 'react';

interface SliderProps {
  label: string;
  value: number;
  range: { min: number; max: number };
  unit: '%' | 'px';
  onChange(value: number): void;
}

/** 原生 range，方向鍵調整由瀏覽器處理。拖曳途中就會持續回報。 */
export function Slider({ label, value, range, unit, onChange }: SliderProps) {
  const id = useId();
  const text = `${value}${unit}`;
  return (
    <div className="slider">
      <label className="slider__label" htmlFor={id}>
        {label}
      </label>
      <output className="slider__value" htmlFor={id}>
        {text}
      </output>
      <input
        id={id}
        type="range"
        className="slider__input"
        min={range.min}
        max={range.max}
        step={1}
        value={value}
        aria-valuetext={text}
        onChange={(e) => onChange(Number(e.target.value))}
      />
    </div>
  );
}
