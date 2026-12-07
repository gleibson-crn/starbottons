import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  inject,
  type OnDestroy,
  input,
  output,
  signal,
} from '@angular/core';
import { sniffImageMime } from '../../utils';

const MB = 1024 * 1024;

/** Arquivo recusado na validação em lote: nome + motivo legível. */
export interface RejectedFile {
  readonly name: string;
  readonly reason: string;
}

/**
 * FileDropzone — área de soltar + botão "Procurar" com validação client-side.
 *
 * Acessibilidade: o input de arquivo nativo carrega o label; a zona inteira é
 * clicável mas o teclado opera pelo botão/label (sem `div onClick`). O estado
 * de arraste é apenas visual; erros são emitidos para anúncio via toast/aria.
 * Em modo múltiplo o `<input>` ganha o atributo `multiple` (o leitor de tela
 * anuncia "vários arquivos") e cada recusa é reportada por nome via
 * `filesRejected`, permitindo mensagem individual acessível por item.
 *
 * Colar (Ctrl+V): também aceita imagens da área de transferência enquanto a
 * JANELA DO APP estiver ativa (não precisa deixar o mouse sobre a caixa). Um
 * coordenador estático escuta o `paste` uma vez e roteia para a caixa VISÍVEL;
 * havendo mais de uma visível, o hover/foco desempata, senão não cola em nenhuma.
 */
@Component({
  selector: 'app-file-dropzone',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [],
  templateUrl: './file-dropzone.html',
  styleUrl: './file-dropzone.scss',
})
export class FileDropzone implements OnDestroy {
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);

  /** Instâncias vivas + 1 listener compartilhado de `paste` (roteia p/ a certa). */
  private static readonly instances = new Set<FileDropzone>();
  private static listening = false;

  constructor() {
    FileDropzone.instances.add(this);
    FileDropzone.ensureListener();
  }

  ngOnDestroy(): void {
    FileDropzone.instances.delete(this);
    FileDropzone.maybeStopListener();
  }
  /** MIME types aceitos. */
  readonly accept = input<readonly string[]>(['image/png', 'image/jpeg']);
  /** Tamanho máximo em MB. */
  readonly maxMb = input<number>(25);
  /** Quando `true`, aceita e valida vários arquivos por vez. */
  readonly multiple = input<boolean>(false);
  /** Rótulo do botão de busca. Vira "Adicionar arquivo" quando já há itens. */
  readonly browseLabel = input<string>('Procurar arquivo');
  /** Modo compacto: ocupa menos altura (menos padding, ícone menor). */
  readonly compact = input<boolean>(false);

  readonly fileAccepted = output<File>();
  readonly fileRejected = output<string>();
  /** Modo múltiplo: todos os arquivos válidos de uma seleção/arraste. */
  readonly filesAccepted = output<File[]>();
  /** Modo múltiplo: itens recusados, cada um com nome e motivo. */
  readonly filesRejected = output<RejectedFile[]>();

  readonly dragging = signal(false);
  /** Mouse sobre o dropzone — desempata o colar quando há várias caixas visíveis. */
  private readonly hover = signal(false);
  /** Foco dentro do dropzone (botão/input) — desempate secundário do colar. */
  private readonly focusWithin = signal(false);

  get acceptAttr(): string {
    return this.accept().join(',');
  }

  onDragOver(event: DragEvent): void {
    event.preventDefault();
    this.dragging.set(true);
  }

  onDragLeave(): void {
    this.dragging.set(false);
  }

  onDrop(event: DragEvent): void {
    event.preventDefault();
    this.dragging.set(false);
    void this.ingest(Array.from(event.dataTransfer?.files ?? []));
  }

  onInputChange(event: Event): void {
    const input = event.target as HTMLInputElement;
    void this.ingest(Array.from(input.files ?? []));
    input.value = '';
  }

  onMouseEnter(): void {
    this.hover.set(true);
  }

  onMouseLeave(): void {
    this.hover.set(false);
  }

  onFocusIn(): void {
    this.focusWithin.set(true);
  }

  onFocusOut(): void {
    this.focusWithin.set(false);
  }

  /** Garante o único listener de `paste` no document (captura). */
  private static ensureListener(): void {
    if (FileDropzone.listening || typeof document === 'undefined') {
      return;
    }
    document.addEventListener('paste', FileDropzone.handleDocumentPaste, true);
    FileDropzone.listening = true;
  }

  /** Remove o listener quando não há mais dropzones vivos. */
  private static maybeStopListener(): void {
    if (FileDropzone.instances.size === 0 && FileDropzone.listening) {
      document.removeEventListener('paste', FileDropzone.handleDocumentPaste, true);
      FileDropzone.listening = false;
    }
  }

  /**
   * O `paste` só dispara com a janela ATIVA. Roteia a imagem colada para a caixa
   * de envio VISÍVEL; com várias visíveis, o hover/foco desempata; sem desempate,
   * não cola (evita colar na caixa errada).
   */
  private static handleDocumentPaste = (event: Event): void => {
    const visible = [...FileDropzone.instances].filter((d) => d.isVisible());
    if (visible.length === 0) {
      return;
    }
    const target =
      visible.find((d) => d.hover()) ??
      visible.find((d) => d.focusWithin()) ??
      (visible.length === 1 ? visible[0] : null);
    target?.pasteFromClipboard(event as ClipboardEvent);
  };

  /** Este dropzone está renderizado/visível na tela? */
  private isVisible(): boolean {
    const el = this.host.nativeElement;
    return typeof el.checkVisibility === 'function'
      ? el.checkVisibility()
      : el.offsetParent !== null;
  }

  /** Extrai as imagens da área de transferência e as envia por `ingest`. */
  pasteFromClipboard(event: ClipboardEvent): void {
    const items = event.clipboardData?.items;
    if (!items) {
      return;
    }
    const files: File[] = [];
    for (const item of Array.from(items)) {
      if (item.kind === 'file' && item.type.startsWith('image/')) {
        const file = item.getAsFile();
        if (file) {
          files.push(file);
        }
      }
    }
    if (files.length === 0) {
      return;
    }
    event.preventDefault();
    void this.ingest(files);
  }

  /** Roteia para o fluxo single (default) ou o de lote conforme `multiple`. */
  private ingest(files: File[]): Promise<void> {
    if (files.length === 0) {
      return Promise.resolve();
    }
    return this.multiple() ? this.handleMany(files) : this.handle(files[0]);
  }

  private async handle(file: File): Promise<void> {
    const error = await this.validate(file);
    if (error) {
      this.fileRejected.emit(error);
      return;
    }
    this.fileAccepted.emit(file);
  }

  private async handleMany(files: File[]): Promise<void> {
    const accepted: File[] = [];
    const rejected: RejectedFile[] = [];
    for (const file of files) {
      const error = await this.validate(file);
      if (error) {
        rejected.push({ name: file.name, reason: error });
      } else {
        accepted.push(file);
      }
    }
    if (accepted.length > 0) {
      this.filesAccepted.emit(accepted);
    }
    if (rejected.length > 0) {
      this.filesRejected.emit(rejected);
    }
  }

  private async validate(file: File): Promise<string | null> {
    if (!this.accept().includes(file.type)) {
      return 'Formato inválido. Envie PNG ou JPEG.';
    }
    if (file.size > this.maxMb() * MB) {
      return `Arquivo muito grande (máx. ${this.maxMb()} MB).`;
    }
    const signature = await this.sniff(file);
    if (!signature || !this.accept().includes(signature)) {
      return 'O conteúdo do arquivo não parece uma imagem PNG/JPEG válida.';
    }
    return null;
  }

  /** Lê os primeiros bytes e confere a assinatura real (anti-forja de MIME). */
  private async sniff(file: File): Promise<string | null> {
    const buffer = await file.slice(0, 12).arrayBuffer();
    return sniffImageMime(new Uint8Array(buffer));
  }
}
