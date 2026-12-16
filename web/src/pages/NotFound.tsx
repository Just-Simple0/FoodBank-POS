import { Link } from "react-router";
import { PageHeader } from "../components/PageHeader";

export function NotFound() {
  return (
    <>
      <PageHeader title="없는 화면이에요" description="주소가 바뀌었거나 잘못 입력됐어요." />
      <Link to="/" className="font-semibold text-leaf underline underline-offset-4 hover:text-leaf-strong">
        대시보드로 가기
      </Link>
    </>
  );
}
