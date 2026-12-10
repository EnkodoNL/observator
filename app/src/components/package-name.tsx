// SPDX-License-Identifier: FSL-1.1-ALv2
import { Fragment } from "react";

/**
 * A package or module name that may wrap after "/" and ".", so a Go module path or a name like
 * array.prototype.findlastindex wraps in a narrow column instead of widening the table. Hyphens
 * allow a break already. Copying the name copies it unchanged.
 */
export function PackageName({ name }: { name: string }) {
  return name.split(/(?<=[/.])/).map((part, i) => (
    <Fragment key={i}>
      {i > 0 && <wbr />}
      {part}
    </Fragment>
  ));
}
