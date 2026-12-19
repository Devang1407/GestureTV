import {TextColor, TextStyle, TextView} from '@wearables-ui-toolkit/mrbd';

export function Eyebrow({children}: {children: string}) {
  return (
    <TextView as="p" textStyle={TextStyle.LABEL} textColor={TextColor.SECONDARY}>
      {children}
    </TextView>
  );
}

export function Field({label, value}: {label: string; value: string}) {
  return (
    <div className="field">
      <Eyebrow>{label}</Eyebrow>
      <TextView as="p" textStyle={TextStyle.META1}>{value}</TextView>
    </div>
  );
}
