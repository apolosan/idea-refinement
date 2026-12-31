import { WorkflowError } from "./errors.ts";
import { DEFAULT_LANGUAGE, messages, type Language } from "./i18n.ts";

export interface ControlledStageProcessHandle {
	pause(): void;
	resume(): void;
	stop(reason?: string): void;
}

export class WorkflowRuntimeControl {
	private currentHandle?: ControlledStageProcessHandle;
	private runStartedAt?: number;
	private paused = false;
	private stopRequested = false;
	private stopReason = "";
	language: Language = DEFAULT_LANGUAGE;

	startRun(): void {
		this.runStartedAt = Date.now();
		this.paused = false;
		this.stopRequested = false;
		this.stopReason = "";
		this.currentHandle = undefined;
	}

	finishRun(): void {
		this.currentHandle = undefined;
		this.runStartedAt = undefined;
		this.paused = false;
		this.stopRequested = false;
		this.stopReason = "";
	}

	attachProcess(handle: ControlledStageProcessHandle): void {
		this.currentHandle = handle;
		if (this.stopRequested) {
			handle.stop(this.stopReason);
			return;
		}
		if (this.paused) {
			handle.pause();
		}
	}

	detachProcess(handle: ControlledStageProcessHandle): void {
		if (this.currentHandle === handle) {
			this.currentHandle = undefined;
		}
	}

	isRunActive(): boolean {
		return this.runStartedAt !== undefined;
	}

	isPaused(): boolean {
		return this.paused;
	}

	isStopRequested(): boolean {
		return this.stopRequested;
	}

	getStopReason(): string {
		return this.stopReason;
	}

	getElapsedMs(): number {
		if (this.runStartedAt === undefined) return 0;
		return Math.max(0, Date.now() - this.runStartedAt);
	}

	ensureNotStopped(): void {
		if (this.stopRequested) {
			throw new WorkflowError("stopped", this.stopReason);
		}
	}

	togglePause(): { paused: boolean; message: string } {
		if (!this.isRunActive()) {
			return { paused: false, message: messages(this.language).errors.notRunning };
		}
		if (this.stopRequested) {
			return { paused: this.paused, message: this.stopReason };
		}

		this.paused = !this.paused;
		if (this.currentHandle) {
			if (this.paused) this.currentHandle.pause();
			else this.currentHandle.resume();
		}

		return {
			paused: this.paused,
			message: messages(this.language).errors[this.paused ? "paused" : "resumed"],
		};
	}

	requestStop(reason = messages(this.language).errors.stopped): { message: string } {
		if (!this.isRunActive()) {
			return { message: messages(this.language).errors.notRunning };
		}
		if (this.stopRequested) {
			return { message: this.stopReason };
		}

		this.stopRequested = true;
		this.stopReason = reason;
		this.currentHandle?.stop(reason);
		return { message: reason };
	}
}
