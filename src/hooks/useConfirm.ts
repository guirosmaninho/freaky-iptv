import { useContext } from 'react';
import { DialogContext, type DialogApi } from '../components/confirmDialogContext';

export type { ConfirmOptions, PromptOptions } from '../components/confirmDialogContext';

/** Replaces window.confirm: resolves true only when the user confirms. */
export function useConfirm(): DialogApi['confirm'] {
  const api = useContext(DialogContext);
  if (!api) throw new Error('useConfirm must be used inside <ConfirmProvider>.');
  return api.confirm;
}

/** Replaces window.prompt: resolves the entered text, or null when cancelled. */
export function usePrompt(): DialogApi['prompt'] {
  const api = useContext(DialogContext);
  if (!api) throw new Error('usePrompt must be used inside <ConfirmProvider>.');
  return api.prompt;
}
