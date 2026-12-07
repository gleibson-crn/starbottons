import {
  ChangeDetectionStrategy,
  Component,
  HostListener,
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
 * Colar (Ctrl+V): também aceita imagens da área de transferência. Como pode
 * haver mais de um dropzone na tela, o `paste` só é consumido pelo dropzone
 * sob o MOUSE (hover) ou com FOCO dentro dele — evita colar em vários de uma vez.
 */
@Component({
  selector: 'app-file-dropzone',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [],
  templateUrl: './file-dropzone.html',
  styleUrl: './file-dropzone.scss',
})
export class FileDropzone {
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
  /** Mouse sobre o dropzone — habilita colar (Ctrl+V) neste. */
  private readonly hover = signal(false);
  /** Foco dentro do dropzone (botão/input) — também habilita colar. */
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

  /**
   * Cola imagens da área de transferência (Ctrl+V). Só age se este dropzone
   * estiver sob o mouse ou com foco — assim a imagem vai para o dropzone certo
   * quando há vários na tela.
   */
  @HostListener('document:paste', ['$event'])
  onPaste(event: ClipboardEvent): void {
    if (!this.hover() && !this.focusWithin()) {
      return;
    }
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
