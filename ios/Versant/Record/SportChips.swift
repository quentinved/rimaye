import SwiftUI
import VersantKit

/// The sport of the next recording, one chip each; the chosen one carries its name. The chips scroll across the
/// whole record panel and fade at its edges, so one slides under the panel's rim, never out over the map.
struct SportChips: View {
    let recorder: Recorder
    /// The panel's own side padding, which the chips run through to reach its edges.
    let inset: CGFloat

    var body: some View {
        ScrollViewReader { scroller in
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 8) {
                    ForEach(Sport.allCases) { sport in
                        let chosen = sport == recorder.sport
                        Button { recorder.sport = sport } label: {
                            HStack(spacing: 6) {
                                Image(systemName: sport.symbol)
                                if chosen { Text(sport.label).lineLimit(1) }
                            }
                            .font(.subheadline.weight(.semibold))
                            .padding(.horizontal, chosen ? 14 : 0)
                            .frame(minWidth: 44, minHeight: 44)
                            .background(chosen ? AnyShapeStyle(Theme.accent) : AnyShapeStyle(Theme.card), in: Capsule())
                            .overlay(Capsule().strokeBorder(Theme.hairline))
                            .contentShape(Capsule())
                        }
                        .foregroundStyle(.white)
                        .id(sport)
                        .accessibilityLabel(Text(sport.label))
                        .accessibilityAddTraits(chosen ? .isSelected : [])
                    }
                }
            }
            .contentMargins(.horizontal, inset, for: .scrollContent)
            .mask {
                LinearGradient(stops: [
                    .init(color: .clear, location: 0), .init(color: .black, location: 0.04),
                    .init(color: .black, location: 0.96), .init(color: .clear, location: 1),
                ], startPoint: .leading, endPoint: .trailing)
            }
            .padding(.horizontal, -inset) // the first chip still lines up with the rest of the panel
            // The sport kept from the last outing may be one of the last: it is brought into sight.
            .onAppear { scroller.scrollTo(recorder.sport, anchor: .center) }
            .onChange(of: recorder.sport) { _, sport in
                withAnimation(.snappy) { scroller.scrollTo(sport, anchor: .center) }
            }
        }
        .sensoryFeedback(.selection, trigger: recorder.sport)
    }
}
