import SwiftUI
import UniformTypeIdentifiers
import VersantKit

/// Choosing a line to follow: a Versant itinerary, a line followed before, a GPX file, or a link shared from
/// Versant on a computer. Its line is drawn on the record map under the trace.
struct GuidePicker: View {
    @Environment(AppModel.self) private var app
    @Environment(Recorder.self) private var recorder
    @Environment(\.dismiss) private var dismiss
    @State private var query = ""
    @State private var results: [Itinerary] = []
    @State private var failure: String?
    /// The itinerary whose line is being fetched.
    @State private var loading: String?
    @State private var saved = SavedLines.all()
    @State private var importing = false
    @State private var unreadable = false

    var body: some View {
        NavigationStack {
            List {
                if results.isEmpty {
                    Section {
                        // White as the row below, the icon tinted: Color.primary, since .primary is the tint in a button.
                        Button { importing = true } label: {
                            Label { Text("Import a GPX file").foregroundStyle(Color.primary) } icon: {
                                Image(systemName: "square.and.arrow.down")
                            }
                        }
                        HStack {
                            Label("Paste a link to a line", systemImage: "link")
                            Spacer()
                            // Pastes with no "Allow Paste" question; the text lands in the search, which reads links.
                            PasteButton(payloadType: String.self) { texts in
                                Task { @MainActor in query = texts.first ?? "" }
                            }
                            .labelStyle(.iconOnly)
                            .buttonBorderShape(.capsule)
                        }
                    } header: {
                        Text("From a computer or another app")
                    } footer: {
                        // swiftlint:disable:next line_length
                        Text("Planned on a computer? In Plan, Share link copies a link to paste here, and Export GPX gives a file to AirDrop to this phone.")
                    }
                    // The lines followed before are on the phone: they need no network.
                    if !saved.isEmpty {
                        Section("Lines on this phone") {
                            ForEach(saved, id: \.self) { guide in
                                Button(guide.title) {
                                    app.follow(guide)
                                    dismiss()
                                }
                                .foregroundStyle(.primary)
                            }
                            .onDelete { rows in
                                rows.map { saved[$0] }.forEach(SavedLines.remove)
                                saved = SavedLines.all()
                            }
                        }
                    }
                } else {
                    Section("Itineraries") {
                        ForEach(results) { itinerary in
                            Button { loading = itinerary.id } label: {
                                HStack {
                                    VStack(alignment: .leading, spacing: 3) {
                                        Text(itinerary.title).font(.subheadline.weight(.semibold)).foregroundStyle(.primary)
                                        // Grade and climb first, then the area, cut short when long: one line a row.
                                        // No-break spaces keep "↑ 1,250 m" whole.
                                        let climb = itinerary.heightDiffUp.map { "↑\u{a0}\(Format.metres(Double($0)))\u{a0}m" }
                                        Text([itinerary.grade, climb, itinerary.areas.first].compactMap { $0 }.joined(separator: " · "))
                                            .font(.caption)
                                            .foregroundStyle(.secondary)
                                            .lineLimit(1)
                                    }
                                    Spacer()
                                    if loading == itinerary.id { ProgressView() }
                                }
                            }
                            .buttonStyle(.plain)
                            .disabled(loading != nil)
                        }
                    }
                }
            }
            .overlay {
                if let failure {
                    ContentUnavailableView("Can't reach Rimaye", systemImage: "wifi.slash", description: Text(failure))
                } else if let loading, !results.contains(where: { $0.id == loading }) {
                    ProgressView() // an itinerary from a pasted link
                }
            }
            .searchable(text: $query, placement: .navigationBarDrawer(displayMode: .always), prompt: "Summit, route, place, link")
            .navigationTitle("Follow an itinerary")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } } }
            .onAppear { if let typed = app.options.pickGuide { query = typed } }
            .task(id: query) {
                let text = query.trimmingCharacters(in: .whitespacesAndNewlines)
                if let link = SharedLink(text) { return take(link) }
                guard text.count >= 2 else { return results = [] }
                try? await Task.sleep(for: .milliseconds(300)) // one search per pause in typing
                guard !Task.isCancelled else { return }
                do {
                    results = try await VersantAPI.search(text, server: app.options.server)
                    failure = nil
                } catch is CancellationError {
                } catch let error as URLError where error.code == .cancelled {
                } catch {
                    failure = error.localizedDescription
                }
            }
            // A task of the sheet, so that Cancel ends the request too: a line that comes late is not followed.
            .task(id: loading) {
                guard let loading else { return }
                do {
                    app.follow(try await VersantAPI.guide(loading, server: app.options.server))
                    dismiss()
                } catch {
                    if !Task.isCancelled { failure = error.localizedDescription }
                }
                self.loading = nil
            }
            // Files greys out what the list does not name; .xml is how many apps label their GPX.
            .fileImporter(isPresented: $importing, allowedContentTypes: [UTType(filenameExtension: "gpx") ?? .xml, .xml]) { result in
                guard let file = try? result.get(), let guide = try? Guide(gpx: file) else { return unreadable = true }
                app.follow(guide)
                dismiss()
            }
            .alert("Import failed", isPresented: $unreadable) {
                Button("OK") {}
            } message: {
                Text("This file could not be read as a GPX track.")
            }
        }
    }

    /// A link pasted or typed: a planned line is followed at once, an itinerary is fetched as if picked.
    private func take(_ link: SharedLink) {
        switch link {
        case let .plan(name, sport, line):
            if let sport, recorder.phase == .idle { recorder.sport = sport }
            app.follow(Guide(ref: "line", title: name ?? String(localized: "Shared itinerary"), line: line))
            dismiss()
        case let .itinerary(ref):
            loading = ref
        }
    }
}
