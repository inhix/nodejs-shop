import { AuthField } from './auth-field';
import { nationalPhone, PHONE_CODE, repeatsCode } from './national-phone';

interface PhoneFieldProps {
  label: string;
  error?: string;
  /** The saved phone or what was typed before, with or without the code. */
  defaultValue?: string;
  required?: boolean;
}

/**
 * A phone after a fixed +380 (#405), in "Особисті дані" and at checkout. Sent as shown, without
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
      onChange={({ currentTarget }) => {
        // A whole number pasted or autofilled with its code: drop the repeated part at once.
        if (repeatsCode(currentTarget.value)) {
          currentTarget.value = nationalPhone(currentTarget.value);
        }
      }}
      onBlur={({ currentTarget }) => {
        currentTarget.value = nationalPhone(currentTarget.value);
      }}
    />
  );
}
