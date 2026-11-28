import RbxrubyPage from "@/components/admin/rbxruby/rbxruby-page";
import styles from "@/components/admin/admin-shell.module.css";

export const dynamic = "force-dynamic";

/** Раздел «Автовыкуп» (RBXRUBY, 29.11.2026): деньги, лента, «в работе», правила, рынок. */
export default function AdminRbxrubyPage() {
  return (
    <div className={styles.page}>
      <header className={styles.pageHeader}>
        <div>
          <span className={styles.eyebrow}>RBXRUBY</span>
          <h1>Автовыкуп</h1>
          <p>Площадка выкупает пассы покупателей у своих продавцов. Здесь — баланс, лента выкупов, что в работе, правила и рынок.</p>
        </div>
      </header>
      <RbxrubyPage />
    </div>
  );
}
