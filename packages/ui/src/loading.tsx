/** Holds a figure's place while it loads. Not read out: each region says "Loading" once. */
export const placeholder = (
  <span data-placeholder aria-hidden="true">
    Loading
  </span>
);

/** The one "Loading" a region reads out. */
export const spokenLoading = <span data-sr-only>Loading</span>;
