import type { SlideFlowDocument } from '@shared/documentModel';

export interface HistoryCommand {
  label: string;
  apply: (doc: SlideFlowDocument) => SlideFlowDocument;
  revert: (doc: SlideFlowDocument) => SlideFlowDocument;
}

interface TransactionFrame {
  label: string;
  commands: HistoryCommand[];
}

const MAX_HISTORY_ENTRIES = 150;

/**
 * Clones document structure for undo/redo while sharing immutable heavy binary blobs
 * (`originalPptxBase64` and `MediaAsset.dataBase64`) by reference so edits stay instant.
 */
function cloneDocLightweight(doc: SlideFlowDocument): SlideFlowDocument {
  const { originalPptxBase64, assets, ...rest } = doc;
  const cloned = structuredClone(rest) as SlideFlowDocument;
  cloned.originalPptxBase64 = originalPptxBase64;
  cloned.assets = { ...assets };
  return cloned;
}

/**
 * Reliable command-based undo/redo manager with nested transaction grouping
 * and safe document state snapshots for rollback.
 */
export class HistoryManager {
  private undoStack: HistoryCommand[] = [];
  private redoStack: HistoryCommand[] = [];
  private activeTransaction: TransactionFrame | null = null;
  private transactionSnapshot: SlideFlowDocument | null = null;

  public get canUndo(): boolean {
    return this.undoStack.length > 0;
  }

  public get canRedo(): boolean {
    return this.redoStack.length > 0;
  }

  public get undoLabel(): string | null {
    return this.undoStack.length > 0 ? this.undoStack[this.undoStack.length - 1].label : null;
  }

  public get redoLabel(): string | null {
    return this.redoStack.length > 0 ? this.redoStack[this.redoStack.length - 1].label : null;
  }

  public getCounts(): { undoCount: number; redoCount: number } {
    return { undoCount: this.undoStack.length, redoCount: this.redoStack.length };
  }

  public execute(doc: SlideFlowDocument, command: HistoryCommand): SlideFlowDocument {
    const next = command.apply(doc);
    if (this.activeTransaction) {
      this.activeTransaction.commands.push(command);
      return next;
    }
    this.pushUndo(command);
    this.redoStack = [];
    return next;
  }

  /**
   * Executes a state-transforming operation safely by creating a structural inverse
   * command if no granular inverse is specified, preserving full rollback guarantees.
   */
  public commitTransform(
    doc: SlideFlowDocument,
    label: string,
    mutator: (draft: SlideFlowDocument) => SlideFlowDocument
  ): SlideFlowDocument {
    const before = cloneDocLightweight(doc);
    const after = mutator(cloneDocLightweight(doc));
    after.dirty = true;
    after.lastModified = Date.now();

    const command: HistoryCommand = {
      label,
      apply: () => cloneDocLightweight(after),
      revert: () => cloneDocLightweight(before),
    };
    return this.execute(doc, command);
  }

  public beginTransaction(doc: SlideFlowDocument, label: string): void {
    if (this.activeTransaction) {
      this.commitTransaction();
    }
    this.transactionSnapshot = cloneDocLightweight(doc);
    this.activeTransaction = { label, commands: [] };
  }

  public commitTransaction(): void {
    if (!this.activeTransaction) return;
    const tx = this.activeTransaction;
    this.activeTransaction = null;
    this.transactionSnapshot = null;

    if (tx.commands.length === 0) return;
    const composite: HistoryCommand = {
      label: tx.label,
      apply: (d) => tx.commands.reduce((acc, cmd) => cmd.apply(acc), d),
      revert: (d) => {
        let cur = d;
        for (let i = tx.commands.length - 1; i >= 0; i--) {
          cur = tx.commands[i].revert(cur);
        }
        return cur;
      },
    };
    this.pushUndo(composite);
    this.redoStack = [];
  }

  public rollbackTransaction(): SlideFlowDocument | null {
    const snap = this.transactionSnapshot;
    this.activeTransaction = null;
    this.transactionSnapshot = null;
    return snap;
  }

  public undo(doc: SlideFlowDocument): SlideFlowDocument {
    if (this.activeTransaction) {
      this.commitTransaction();
    }
    const cmd = this.undoStack.pop();
    if (!cmd) return doc;
    const restored = cmd.revert(doc);
    this.redoStack.push(cmd);
    return restored;
  }

  public redo(doc: SlideFlowDocument): SlideFlowDocument {
    if (this.activeTransaction) return doc;
    const cmd = this.redoStack.pop();
    if (!cmd) return doc;
    const reapplied = cmd.apply(doc);
    this.undoStack.push(cmd);
    return reapplied;
  }

  public clear(): void {
    this.undoStack = [];
    this.redoStack = [];
    this.activeTransaction = null;
    this.transactionSnapshot = null;
  }

  private pushUndo(cmd: HistoryCommand): void {
    this.undoStack.push(cmd);
    if (this.undoStack.length > MAX_HISTORY_ENTRIES) {
      this.undoStack.shift();
    }
  }
}
