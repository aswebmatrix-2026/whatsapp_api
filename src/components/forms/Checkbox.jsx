export default function Checkbox({ id, label, hint, ...rest }) {
  return (
    <div className="checkbox">
      <input id={id} type="checkbox" className="checkbox__input" {...rest} />
      <label htmlFor={id} className="checkbox__label">
        {label}
        {hint && <span className="checkbox__hint">{hint}</span>}
      </label>
    </div>
  );
}
