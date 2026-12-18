import { createContext } from 'react';

/** Already translated text: callers pass `t(...)` results. */
export interface ConfirmOptions {
  title: string;
  message?: string;
  confirmLabel: string;
  cancelLabel?: string;
  /** `danger` styles the confirm action as destructive. */
  tone?: 'default' | 'danger';
}

/** Already translated text, like ConfirmOptions. */
export interface PromptOptions {
  title: string;
  label: string;
  initialValue?: string;
  confirmLabel: string;
  cancelLabel?: string;
  /** Returns an error to show under the field, or null when the value is acceptable. */
  validate?: (value: string) => string | null;
}

export type DialogRequest =
  | { id: number; kind: 'confirm'; options: ConfirmOptions; resolve: (value: boolean) => void }
  | { id: number; kind: 'prompt'; options: PromptOptions; resolve: (value: string | null) => void };

export interface DialogApi {
  confirm: (options: ConfirmOptions) => Promise<boolean>;
  prompt: (options: PromptOptions) => Promise<string | null>;
}

export const DialogContext = createContext<DialogApi | null>(null);
