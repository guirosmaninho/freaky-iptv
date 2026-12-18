/** Plural forms keyed by CLDR category; `other` is always required. */
export type PluralForms = Partial<Record<Intl.LDMLPluralRule, string>> & { other: string };

const rulesByLocale = new Map<string, Intl.PluralRules>();
const numbersByLocale = new Map<string, Intl.NumberFormat>();

function cached<T>(cache: Map<string, T>, locale: string, create: (locale: string) => T): T {
  let value = cache.get(locale);
  if (!value) {
    try {
      value = create(locale);
    } catch {
      value = create('en-US');
    }
    cache.set(locale, value);
  }
  return value;
}

/** CLDR plural category for `count` in `locale` (e.g. 'one' or 'other'). */
export function pluralCategory(locale: string, count: number): Intl.LDMLPluralRule {
  return cached(rulesByLocale, locale, value => new Intl.PluralRules(value)).select(count);
}

/**
 * Pick the plural form for `count` and replace `{count}` with the
 * locale-formatted number. Pass already-translated forms, for example
 * `plural(locale, n, { one: t('{count} channel'), other: t('{count} channels') })`.
 */
export function plural(locale: string, count: number, forms: PluralForms): string {
  const form = forms[pluralCategory(locale, count)] ?? forms.other;
  if (!form.includes('{count}')) return form;
  const formatted = cached(numbersByLocale, locale, value => new Intl.NumberFormat(value)).format(count);
  return form.replaceAll('{count}', formatted);
}

/**
 * Choose the English key for copy that is translated later, such as a notice.
 * English and European Portuguese share the categories for whole numbers
 * (`one` only for 1), so the key chosen here also fits the translation.
 */
export function pluralKey(count: number, forms: { one: string; other: string }): string {
  return pluralCategory('en-US', count) === 'one' ? forms.one : forms.other;
}
