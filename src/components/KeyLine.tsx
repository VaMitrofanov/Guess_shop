import { keyParts } from "../../bots/shared/key-steps";

/** Строка шага из `key-steps.ts`: кнопки Roblox — жирным, что ввести или отметить — плашкой. */
export default function KeyLine({ line, codeClass }: { line: string; codeClass?: string }) {
  return keyParts(line).map((part, i) =>
    part.kind === "bold" ? <b key={i}>{part.text}</b>
      : part.kind === "code" ? <code key={i} className={codeClass}>{part.text}</code>
      : part.text);
}
