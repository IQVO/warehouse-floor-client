import { useState } from "react";
import { Card } from "@warehouse/ui-kit";

export function SitePrompt({ onSite }: { onSite: (site: string) => void }) {
  const [text, setText] = useState("");
  return (
    <Card title="Which site?">
      <form
        className="floor-field"
        onSubmit={(e) => {
          e.preventDefault();
          if (text.trim() !== "") onSite(text.trim());
        }}
      >
        <label htmlFor="floor-count-site">Site code</label>
        <input id="floor-count-site" className="floor-input" value={text} onChange={(e) => setText(e.target.value)} />
        <button type="submit" className="floor-btn floor-btn--primary">
          Show counts
        </button>
      </form>
    </Card>
  );
}
