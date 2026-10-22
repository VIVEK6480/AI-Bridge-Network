
import os
from dotenv import load_dotenv
from google import genai
from google.genai import types


def fetch_models(client):
    """Fetch models that support text generation."""
    print("\nFetching available Gemini models...")

    all_models = list(client.models.list())

    models = [
        model for model in all_models
        if "generateContent" in (
            getattr(model, "supported_actions", None) or []
        )
    ]

    return models


def select_model(models):
    """Display models and let the user select one."""
    if not models:
        print("No models supporting generateContent were found.")
        return None

    print("\n" + "=" * 75)
    print("                 AVAILABLE GEMINI MODELS")
    print("=" * 75)

    for i, model in enumerate(models, start=1):
        name = getattr(model, "name", None) or "Unknown"
        display_name = getattr(model, "display_name", None) or name

        print(f"{i:>3}. {display_name} ({name})")

    print("=" * 75)

    while True:
        choice = input(
            "\nSelect model number, 'refresh', or 'exit': "
        ).strip().lower()

        if choice == "exit":
            return None

        if choice == "refresh":
            return "refresh"

        if choice.isdigit():
            index = int(choice) - 1

            if 0 <= index < len(models):
                return models[index].name

        print("Invalid selection. Please enter a listed model number.")


def chat_with_model(client, model_name):
    """Chat with the selected model while retaining conversation history."""
    history = []

    print("\n" + "=" * 65)
    print(f"Selected model: {model_name}")
    print("Start chatting!")
    print("Commands: exit | switch | clear")
    print("=" * 65)

    while True:
        prompt = input("\nYou: ").strip()

        if not prompt:
            continue

        command = prompt.lower()

        if command in ("exit", "quit"):
            print("\nChat ended.")
            return "exit"

        if command == "switch":
            print("\nReturning to model selection...")
            return "switch"

        if command == "clear":
            history.clear()
            print("Conversation history cleared.")
            continue

        # Add the current user message to the conversation.
        history.append(
            types.Content(
                role="user",
                parts=[types.Part(text=prompt)]
            )
        )

        try:
            response = client.models.generate_content(
                model=model_name,
                contents=history
            )

            answer = response.text

            if not answer:
                print("\nGemini returned no text response.")
                history.pop()
                continue

            print(f"\nGemini: {answer}")

            # Save Gemini's response so the next question has context.
            history.append(
                types.Content(
                    role="model",
                    parts=[types.Part(text=answer)]
                )
            )

        except KeyboardInterrupt:
            # Remove the unanswered user message from history.
            if history and getattr(history[-1], "role", None) == "user":
                history.pop()

            print("\n\nRequest interrupted. You can continue chatting.")
            continue

        except Exception as error:
            # Remove the unanswered user message.
            if history and getattr(history[-1], "role", None) == "user":
                history.pop()

            print(f"\nGemini API error: {error}")


def main():
    load_dotenv()

    api_key = os.getenv("GEMINI_API_KEY")

    if not api_key:
        print("ERROR: GEMINI_API_KEY not found in .env")
        print("Make sure .env is in the project folder.")
        return

    try:
        client = genai.Client(api_key=api_key)

        while True:
            models = fetch_models(client)
            selected_model = select_model(models)

            if selected_model is None:
                print("\nGoodbye, Vivek!")
                break

            if selected_model == "refresh":
                continue

            result = chat_with_model(client, selected_model)

            if result == "exit":
                print("Goodbye, Vivek!")
                break

    except KeyboardInterrupt:
        print("\n\nProgram interrupted. Goodbye, Vivek!")

    except Exception as error:
        print(f"\nUnable to load Gemini models: {error}")


if __name__ == "__main__":
    main()
