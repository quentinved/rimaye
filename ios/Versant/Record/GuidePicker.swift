import SwiftUI

/// Choosing a Versant itinerary to follow: its line is drawn on the record map under the trace.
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

    var body: some View {
        NavigationStack {
            List(results) { itinerary in
                Button { loading = itinerary.id } label: {
                    HStack {
                        VStack(alignment: .leading, spacing: 3) {
                            Text(itinerary.title).font(.subheadline.weight(.semibold)).foregroundStyle(.primary)
                            Text([itinerary.areas.first, itinerary.grade, itinerary.heightDiffUp.map { "↑ \($0) m" }]
                                .compactMap { $0 }.joined(separator: " · "))
                                .font(.caption)
                                .foregroundStyle(.secondary)
                        }
                        Spacer()
                        if loading == itinerary.id { ProgressView() }
                    }
                }
                .buttonStyle(.plain)
                .disabled(loading != nil)
            }
            .overlay {
                if let failure {
                    ContentUnavailableView("Can't reach Versant", systemImage: "wifi.slash", description: Text(failure))
                } else if results.isEmpty, saved.isEmpty {
                    ContentUnavailableView("Find an itinerary", systemImage: "magnifyingglass",
                                           description: Text("Search a summit or a route. Its line shows on the map while you record."))
                } else if results.isEmpty {
                    // The lines followed before are on the phone: they need no network.
                    List {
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
                }
            }
            .searchable(text: $query, placement: .navigationBarDrawer(displayMode: .always), prompt: "Summit, route, place")
            .navigationTitle("Follow an itinerary")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } } }
            .onAppear { if let typed = app.options.pickGuide { query = typed } }
            .task(id: query) {
                let text = query.trimmingCharacters(in: .whitespaces)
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
        }
    }
}
