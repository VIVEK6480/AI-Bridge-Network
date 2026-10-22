import os
import json
from pathlib import Path
from ultralytics import YOLO

def run_inference_menu():
    print("Loading YOLOv8 Nano model...")
    model = YOLO("yolov8n.pt")
    
    base_dir = Path(__file__).resolve().parent.parent
    images_dir = base_dir / "images"
    output_json_path = base_dir / "task2_output.json"
    
    # Load existing results if file exists to keep them updated
    if output_json_path.exists():
        with open(output_json_path, "r") as f:
            try:
                results_data = json.load(f)
            except json.JSONDecodeError:
                results_data = []
    else:
        results_data = []

    # Gather image files
    image_files = (
        list(images_dir.glob("*.jpg")) + 
        list(images_dir.glob("*.png")) + 
        list(images_dir.glob("*.jpeg")) + 
        list(images_dir.glob("*.webp"))
    )
    
    if not image_files:
        print(f"No images found in {images_dir}. Please place images there.")
        return

    while True:
        print("\n================== TASK 2: IMAGE DETECTION MENU ==================")
        for idx, img_path in enumerate(image_files):
            print(f"[{idx + 1}] Image: {img_path.name}")
        print("[0] Exit")
        
        try:
            choice = input("\nEnter the number of the image to run detection on: ")
        except KeyboardInterrupt:
            print("\nExiting program gracefully. Goodbye!")
            break
        
        if choice.strip() == '0':
            print("Exiting program. Thank you!")
            break
        
        try:
            img_idx = int(choice) - 1
            if 0 <= img_idx < len(image_files):
                selected_img = image_files[img_idx]
                print(f"\nScanning image: {selected_img.name}...")
                
                results = model(str(selected_img))
                
                detected_counts = {}
                
                for r in results:
                    for box in r.boxes:
                        cls_id = int(box.cls[0])
                        conf = float(box.conf[0]) * 100
                        class_name = model.names[cls_id]
                        
                        if class_name in detected_counts:
                            detected_counts[class_name]["quantity"] += 1
                            detected_counts[class_name]["confidence_percentage"] = round(conf, 1)
                        else:
                            detected_counts[class_name] = {
                                "object": class_name,
                                "quantity": 1,
                                "confidence_percentage": round(conf, 1)
                            }
                
                objects_list = list(detected_counts.values())
                
                # Safely check for both 'image' and 'filename' keys to prevent KeyError
                existing_entry = next(
                    (item for item in results_data if item.get("image") == selected_img.name or item.get("filename") == selected_img.name), 
                    None
                )
                
                if existing_entry:
                    existing_entry["image"] = selected_img.name
                    if "filename" in existing_entry:
                        del existing_entry["filename"]
                    existing_entry["objects"] = objects_list
                else:
                    results_data.append({
                        "image": selected_img.name,
                        "objects": objects_list
                    })
                
                with open(output_json_path, "w") as f:
                    json.dump(results_data, f, indent=4)
                
                print(f"[Success] Detection complete! Saved to task2_output.json")
                
                print("\nDetected Objects Summary:")
                for obj in objects_list:
                    print(f" - Object: {obj['object']} | Quantity: {obj['quantity']} | Confidence: {obj['confidence_percentage']}%")
            else:
                print("[Error] Invalid choice! Please enter a valid number.")
        except ValueError:
            print("[Error] Please enter a valid number.")

if __name__ == "__main__":
    try:
        run_inference_menu()
    except KeyboardInterrupt:
        print("\nProgram terminated safely. Goodbye!")