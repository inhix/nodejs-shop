import { AuthField } from './auth-field';
import { formatPhoneEdit, nationalPhone, PHONE_CODE } from './national-phone';

interface PhoneFieldProps {
  label: string;
  error?: string;
  /** The saved phone or what was typed before, with or without the code. */
  defaultValue?: string;
  required?: boolean;
}

/**
 * A phone after a fixed +380, grouped while it is typed (#405), in "Особисті дані" and at checkout. Sent as shown, without
 * the code: the API reads it as a Ukrainian number. Foreign numbers (#344) will need a country
 * picker here instead.
 */
export function PhoneField({ defaultValue, ...field }: PhoneFieldProps) {
  return (
    <AuthField
      {...field}
      name="phone"
      type="tel"
      inputMode="tel"
      autoComplete="tel-national"
      startText={PHONE_CODE}
      placeholder="67 123 45 67"
      defaultValue={defaultValue === undefined ? undefined : nationalPhone(defaultValue)}
      onChange={({ currentTarget: input, nativeEvent }) => {
        const forward =
          nativeEvent instanceof InputEvent && nativeEvent.inputType === 'deleteContentForward';
        const { value, caret } = formatPhoneEdit(
          input.value,
          input.selectionStart ?? input.value.length,
          forward,
        );
        if (value === input.value) return;
        input.value = value;
        // Autofill edits fields that have no caret.
        if (document.activeElement === input) input.setSelectionRange(caret, caret);
      }}
    />
  );
}
