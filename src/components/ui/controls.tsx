"use client";

import { useEffect, useState, type ButtonHTMLAttributes, type InputHTMLAttributes } from "react";

function useInteractiveReady() {
  const [ready, setReady] = useState(false);
  useEffect(() => { setReady(true); }, []);
  return ready;
}

// SSR can show a control before its parent's React handlers are attached.
// Match its enabled state to its ability to accept input, so an early action
// cannot disappear when hydration restores the controlled value.
export function Button({ variant = "primary", className = "", disabled, ...props }: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: "primary" | "secondary" | "ghost" | "trust" }) {
  const ready = useInteractiveReady();
  return <button className={`ui-button ui-button-${variant} ${className}`} {...props} disabled={disabled || !ready} />;
}

export function Input({ disabled, ...props }: InputHTMLAttributes<HTMLInputElement>) {
  const ready = useInteractiveReady();
  return <input className="ui-input" {...props} disabled={disabled || !ready} />;
}
