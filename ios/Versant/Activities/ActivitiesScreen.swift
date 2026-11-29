import Charts
import SwiftUI
import UniformTypeIdentifiers
import VersantKit

/// The Activities tab: the year in numbers, then every recording kept on the phone.
struct ActivitiesScreen: View {
    @Environment(AppModel.self) private var app
    @Environment(ActivityStore.self) private var store
    @State private var importing = false
    @State private var failure: String?

    var body: some View {
        @Bindable var app = app
        NavigationStack(path: $app.activityPath) {
            ScrollView {
                LazyVStack(spacing: 14) {
                    if store.activities.isEmpty {
                        ContentUnavailableView {
                            Label("No activity yet", systemImage: "mountain.2")
                        } description: {
                            Text("Record a day out, or bring in a GPX file from a watch or another app.")
                        } actions: {
                            Button("Record") { app.tab = .record }.buttonStyle(.borderedProminent)
                            Button("Import a GPX file") { importing = true }
                        }
                        .padding(.top, 80)
                    } else {
                        YearCard(activities: store.activities)
                        ForEach(store.activities) { activity in
                            NavigationLink(value: activity.id) { ActivityRow(activity: activity) }
                                .buttonStyle(.plain)
                        }
                    }
                    Text(verbatim: "Versant \(Format.appVersion)")
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                        .padding(.top, 12)
                }
                .padding(.horizontal, 16)
                .padding(.bottom, 24)
            }
            .background(Theme.background)
            .navigationTitle("Activities")
            .toolbar {
                Button("Import a GPX file", systemImage: "square.and.arrow.down") { importing = true }
            }
            .navigationDestination(for: UUID.self) { id in
                if let activity = store.activities.first(where: { $0.id == id }) {
                    ActivityScreen(activity: activity)
                }
            }
            // Files greys out what the list does not name; .xml is how many apps label their GPX.
            .fileImporter(isPresented: $importing, allowedContentTypes: [UTType(filenameExtension: "gpx") ?? .xml, .xml],
                          allowsMultipleSelection: true) { result in
                do {
                    var last: Activity?
                    for url in try result.get() { last = try store.importGPX(from: url) }
                    if let last { app.activityPath = [last.id] }
                } catch {
                    failure = String(localized: "This file could not be read as a GPX track.")
                }
            }
            .alert("Import failed", isPresented: Binding(get: { failure != nil }, set: { if !$0 { failure = nil } })) {
                Button("OK") {}
            } message: {
                Text(failure ?? "")
            }
        }
    }
}

/// This year's totals and the climbing of the last twelve weeks.
private struct YearCard: View {
    let activities: [Activity]

    private struct Week: Identifiable {
        var start: Date
        var ascent: Double
        var id: Date { start }
    }

    private var year: [Activity] {
        activities.filter { Calendar.current.isDate($0.start, equalTo: .now, toGranularity: .year) }
    }

    private var weeks: [Week] {
        let calendar = Calendar.current
        guard let thisWeek = calendar.dateInterval(of: .weekOfYear, for: .now)?.start else { return [] }
        return (0..<12).reversed().compactMap { back in
            guard let start = calendar.date(byAdding: .weekOfYear, value: -back, to: thisWeek),
                  let end = calendar.date(byAdding: .weekOfYear, value: 1, to: start) else { return nil }
            return Week(start: start, ascent: activities.filter { $0.start >= start && $0.start < end }.reduce(0) { $0 + $1.stats.ascent })
        }
    }

    var body: some View {
        let year = year, weeks = weeks
        VStack(alignment: .leading, spacing: 14) {
            Text("This year")
                .font(.caption.weight(.semibold))
                .textCase(.uppercase)
                .kerning(0.6)
                .foregroundStyle(.secondary)
            HStack {
                StatTile(label: "Outings", value: "\(year.count)")
                StatTile(label: "Ascent", value: Format.metres(year.reduce(0) { $0 + $1.stats.ascent }), unit: "m")
                StatTile(label: "Distance", value: Format.km(year.reduce(0) { $0 + $1.stats.distance }), unit: "km")
            }
            if weeks.contains(where: { $0.ascent > 0 }) { weeklyChart(weeks) }
        }
        .card()
    }

    private func weeklyChart(_ weeks: [Week]) -> some View {
        Chart(weeks) { week in
            BarMark(x: .value("Week", week.start, unit: .weekOfYear), y: .value("Ascent", week.ascent))
                .cornerRadius(4)
                .foregroundStyle(Theme.accent.gradient)
        }
        .chartXAxis {
            AxisMarks(values: .stride(by: .weekOfYear, count: 4)) { _ in
                AxisValueLabel(format: .dateTime.day().month(.abbreviated))
            }
        }
        .chartYAxis {
            AxisMarks(position: .leading, values: .automatic(desiredCount: 3)) { _ in
                AxisGridLine().foregroundStyle(Theme.hairline)
                AxisValueLabel()
            }
        }
        .frame(height: 110)
        .accessibilityLabel("Metres climbed per week, last twelve weeks")
    }
}

private struct ActivityRow: View {
    let activity: Activity

    var body: some View {
        HStack(spacing: 14) {
            TraceShape(points: activity.preview)
                .stroke(Theme.accent, style: StrokeStyle(lineWidth: 2.5, lineCap: .round, lineJoin: .round))
                .padding(10)
                .frame(width: 76, height: 76)
                .background(Color.black.opacity(0.3), in: RoundedRectangle(cornerRadius: 14, style: .continuous))
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 6) {
                Text(activity.name).font(.headline).lineLimit(1)
                Label {
                    Text(activity.start, format: .dateTime.weekday(.abbreviated).day().month(.abbreviated).year())
                } icon: {
                    Image(systemName: activity.sport.symbol)
                }
                .font(.caption)
                .foregroundStyle(.secondary)
                HStack(spacing: 14) {
                    figure(Format.km(activity.stats.distance), "km")
                    figure(Format.metres(activity.stats.ascent), "m D+")
                    if activity.stats.elapsed > 0 { figure(Format.hours(activity.stats.elapsed), "") }
                }
            }
            Spacer(minLength: 0)
            Image(systemName: "chevron.right").font(.footnote.weight(.semibold)).foregroundStyle(.tertiary)
        }
        .card(padding: 12)
        .contentShape(Rectangle())
    }

    private func figure(_ value: String, _ unit: String) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 3) {
            Text(value).font(Theme.number(15))
            if !unit.isEmpty { Text(unit).font(.caption2.weight(.semibold)).foregroundStyle(.secondary) }
        }
    }
}
