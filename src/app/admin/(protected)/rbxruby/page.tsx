import RbxrubyPage from "@/components/admin/rbxruby/rbxruby-page";
import styles from "@/components/admin/admin-shell.module.css";

export const dynamic = "force-dynamic";

/** Раздел «Автовыкуп» (RBXRUBY, 29.11.2026): «Выкупить сейчас» (ноют + выгодный курс), очередь, рынок, деньги. */
export default function AdminRbxrubyPage() {
  return (
    <div className={styles.page}>
      <header className={styles.pageHeader}>
        <div>
          <span className={styles.eyebrow}>RBXRUBY</span>
          <h1>Автовыкуп</h1>
          <p>Сначала — кто ноет и что выгодно по курсу. Ниже очередь (поднятые уходят первыми), продавцы и деньги.</p>
        </div>
      </header>
      <RbxrubyPage />
    </div>
  );
}
