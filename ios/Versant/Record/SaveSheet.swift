import SwiftUI
import VersantKit

/// The end of a recording: name it, check the numbers, keep it or throw it away.
struct SaveSheet: View {
    @Environment(AppModel.self) private var app
    @Environment(Recorder.self) private var recorder
    @Environment(\.dismiss) private var dismiss
    @State private var name = ""
    @State private var confirmingDiscard = false
    @State private var failure: String?

    var body: some View {
        @Bindable var recorder = recorder
        NavigationStack {
            Form {
                Section("Name") {
                    TextField(String(localized: recorder.sport.label), text: $name)
                    Picker("Sport", selection: $recorder.sport) {
                        ForEach(Sport.allCases) { Label(String(localized: $0.label), systemImage: $0.symbol).tag($0) }
                    }
                }
                Section {
                    HStack {
                        StatTile(label: "Distance", value: Format.km(recorder.stats.distance), unit: "km", size: 22)
                        StatTile(label: "Ascent", value: Format.metres(recorder.stats.ascent), unit: "m", size: 22)
                        StatTile(label: "Time", value: Format.clock(recorder.elapsed(at: .now)), size: 22)
                    }
                }
                if let failure {
                    Section { Text(failure).foregroundStyle(.red) }
                }
                Section {
                    Button("Discard this recording", role: .destructive) { confirmingDiscard = true }
                }
            }
            .navigationTitle("Save activity")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Back") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Save", action: save)
                        .fontWeight(.semibold)
                        .disabled(!recorder.hasPoints)
                }
            }
            .discardConfirmation(isPresented: $confirmingDiscard) {
                app.discardRecording()
                dismiss()
            }
        }
        .presentationDetents([.medium, .large])
    }

    private func save() {
        let typed = name.trimmingCharacters(in: .whitespaces)
        let fallback = recorder.guide?.title ?? String(localized: recorder.sport.label)
        do {
            try app.saveRecording(named: typed.isEmpty ? fallback : typed)
            dismiss()
        } catch {
            failure = error.localizedDescription // the recording is still there: nothing is lost
        }
    }
}

extension View {
    /// The question asked before a recording is thrown away, from the record panel and from the save sheet.
    func discardConfirmation(isPresented: Binding<Bool>, discard: @escaping () -> Void) -> some View {
        confirmationDialog("Discard this recording?", isPresented: isPresented, titleVisibility: .visible) {
            Button("Discard", role: .destructive, action: discard)
        } message: {
            Text("The trace will be deleted for good.")
        }
    }
}
