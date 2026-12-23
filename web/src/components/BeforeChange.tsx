import { Component, type ReactNode } from "react";

/** of가 바뀔 때, React가 문서를 고치기 바로 앞에 부른다. 바뀌기 전 모습을 떠 둘 곳은 여기뿐이다(훅에는 이 자리가 없다). */
export class BeforeChange extends Component<{ of: unknown; onChange: () => void; children: ReactNode }> {
  override getSnapshotBeforeUpdate(prev: { of: unknown }) {
    if (prev.of !== this.props.of) this.props.onChange();
    return null;
  }
  override componentDidUpdate() {}
  override render() {
    return this.props.children;
  }
}
