import type { ButtonHTMLAttributes } from "react";
import { buttonClass, type ButtonSize, type ButtonVariant } from "./ui";

/**
 * The one button of the app. Buttons that stand together get the same `size`, so they are the same height,
 * padding, corner and font; only `variant` (filled, outlined, outlined red) tells them apart.
 */
export function Button({
  variant = "secondary",
  size = "sm",
  type = "button",
  className = "",
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: ButtonVariant;
  size?: ButtonSize;
}) {
  return <button type={type} className={`${buttonClass(variant, size)} ${className}`} {...rest} />;
}
