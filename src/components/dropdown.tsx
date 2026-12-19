import { Children, isValidElement, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { CheckCircleIcon, ChevronRightIcon } from "./icons";

type Option = { value: string; disabled?: boolean; children: ReactNode };
type Props = {
  id?: string;
  className?: string;
  "aria-label": string;
  value: string;
  children: ReactNode;
  onChange: (value: string) => void;
};

// The option elements are only data. Keep the focus on the trigger and render the list in the top layer.
export function Dropdown({ children, value, onChange, className = "hcc-select", id, "aria-label": label }: Props) {
  const entries = Children.toArray(children).flatMap((child) => isValidElement<Option>(child) ? [child.props] : []);
  const selected = entries.findIndex((item) => item.value === value);
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const listId = useId();
  const [index, setIndex] = useState<number | null>(null);
  const open = index !== null;
  const enabled = entries.map((_, i) => i).filter((i) => !entries[i].disabled);

  useLayoutEffect(() => {
    const el = menu.current;
    const button = trigger.current;
    if (!open || !el || !button) return;
    const position = () => {
      const rect = button.getBoundingClientRect();
      const width = Math.min(innerWidth - 16, Math.max(200, rect.width));
      const below = innerHeight - rect.bottom;
      const above = below < 220 && rect.top > below;
      Object.assign(el.style, {
        width: width + "px",
        left: Math.max(8, Math.min(rect.left, innerWidth - width - 8)) + "px",
        top: above ? "auto" : rect.bottom + 4 + "px",
        bottom: above ? innerHeight - rect.top + 4 + "px" : "auto",
        maxHeight: Math.min(300, (above ? rect.top : below) - 12) + "px",
      });
    };
    position();
    el.showPopover?.();
    const outside = (event: Event) => {
      if (!el.contains(event.target as Node) && !button.contains(event.target as Node)) setIndex(null);
    };
    // Close this list before the settings dialog or the canvas receives Escape.
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      setIndex(null);
    };
    window.addEventListener("keydown", escape, true);
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("focusin", outside, true);
    window.addEventListener("scroll", position, true);
    window.addEventListener("resize", position);
    return () => {
      window.removeEventListener("keydown", escape, true);
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("focusin", outside, true);
      window.removeEventListener("scroll", position, true);
      window.removeEventListener("resize", position);
    };
  }, [open]);

  useLayoutEffect(() => {
    if (index !== null) menu.current?.children[index]?.scrollIntoView({ block: "nearest" });
  }, [index]);

  function choose(i: number) {
    const item = entries[i];
    if (!item || item.disabled) return;
    setIndex(null);
    trigger.current?.focus({ preventScroll: true });
    if (value !== item.value) onChange(item.value);
  }

  return (
    <>
      <button type="button" ref={trigger} id={id} role="combobox" aria-label={label} aria-expanded={open}
        aria-controls={open ? listId : undefined} aria-activedescendant={open ? listId + "-" + index : undefined}
        className={className + " hcc-dropdown"} disabled={!enabled.length}
        onClick={() => setIndex(open ? null : enabled.includes(selected) ? selected : enabled[0])}
        onKeyDown={(event) => {
          const key = event.key;
          if (key === "Tab") { setIndex(null); return; }
          if (!["ArrowDown", "ArrowUp", "Enter", " ", "Home", "End"].includes(key)) return;
          event.preventDefault();
          event.stopPropagation();
          if (key === "Home") setIndex(enabled[0]);
          else if (key === "End") setIndex(enabled[enabled.length - 1]);
          else if (key === "Enter" || key === " ") {
            if (open) choose(index);
            else setIndex(enabled.includes(selected) ? selected : enabled[0]);
          } else {
            const start = enabled.indexOf(index ?? selected);
            const step = key === "ArrowDown" ? 1 : -1;
            setIndex(enabled[(start + step + enabled.length) % enabled.length]);
          }
        }}>
        <span className="hcc-grow hcc-cut">{entries[selected]?.children ?? "请选择"}</span>
        <ChevronRightIcon size={14} style={{ transform: "rotate(90deg)" }} />
      </button>
      {open && (
        <div ref={menu} id={listId} popover="manual" role="listbox" aria-label={label} className="hcc-portal hcc-options">
          {entries.map((item, i) => (
            <div key={i} id={listId + "-" + i} role="option" aria-selected={selected === i}
              aria-disabled={item.disabled} data-active={index === i}
              onMouseDown={(e) => e.preventDefault()}
              onClick={(e) => { e.preventDefault(); e.stopPropagation(); choose(i); }}>
              <span className="hcc-grow">{item.children}</span>
              {selected === i && <CheckCircleIcon size={15} />}
            </div>
          ))}
        </div>
      )}
    </>
  );
}
